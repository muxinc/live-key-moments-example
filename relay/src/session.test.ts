import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Feed } from './feed.ts';
import { ffmpegArgs } from './ffmpeg.ts';
import { runSession } from './session.ts';

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

function recordingFeed() {
  const calls = { videoConfigs: 0, audioConfigs: 0, video: [] as { t: number; key: boolean }[], audio: [] as number[], stills: [] as number[] };
  const feed: Feed = {
    videoConfig: () => void calls.videoConfigs++,
    audioConfig: () => void calls.audioConfigs++,
    video: (t, key) => void calls.video.push({ t, key }),
    audio: (t) => void calls.audio.push(t),
    still: (t) => void calls.stills.push(t),
    close: async () => {},
  };
  return { feed, calls };
}

type Process = ReturnType<typeof spawn>;

function fakeMux(port: number) {
  const mux = spawn('ffmpeg', ['-nostdin', '-loglevel', 'error', '-listen', '1', '-i', `rtmp://127.0.0.1:${port}/app/secret-key`, '-map', '0:v', '-c', 'copy', '-f', 'framecrc', '-']);
  let frames = 0;
  mux.stdout.on('data', (chunk: Buffer) => (frames += chunk.toString().split('\n').filter((line) => /^0,/.test(line)).length));
  return { process: mux, closed: once(mux, 'close'), videoFrames: () => frames };
}

// A B-frame H.264 and AAC source, realtime so that it can be paused mid-push.
function pushSource(port: number, seconds: number): Process {
  return spawn('ffmpeg', [
    '-nostdin', '-loglevel', 'error',
    '-re', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-re', '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
    '-t', String(seconds), '-c:v', 'libx264', '-preset', 'veryfast', '-bf', '2', '-g', '60', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-f', 'flv', `rtmp://127.0.0.1:${port}/live/test-game`,
  ]);
}

async function startSession(feed: Feed, options: { signal?: AbortSignal; sourceSilenceMs?: number } = {}) {
  const [relayPort, muxPort] = [await freePort(), await freePort()];
  const mux = fakeMux(muxPort);
  await sleep(300);
  const logs: string[] = [];
  const session = runSession({
    args: ffmpegArgs({
      listenUrl: `rtmp://127.0.0.1:${relayPort}/live/test-game`,
      muxUrl: `rtmp://127.0.0.1:${muxPort}/app/secret-key`,
      stills: { perSecond: 1, width: 640, height: 360 },
    }),
    secrets: ['secret-key'],
    startSeconds: async () => 100.25,
    feed,
    log: (line) => logs.push(line),
    signal: options.signal ?? new AbortController().signal,
    sourceSilenceMs: options.sourceSilenceMs,
  });
  await sleep(300);
  return { relayPort, mux, logs, session };
}

test('a session puts stills, video and audio from a B-frame source on one timeline that starts where the asset left off', async () => {
  const { feed, calls } = recordingFeed();
  const { relayPort, mux, logs, session } = await startSession(feed);
  const source = pushSource(relayPort, 3.5);
  const [result] = await Promise.all([session, once(source, 'close'), mux.closed]);

  assert.equal(result.failure, undefined, String(result.failure));
  assert.ok(result.connected);
  assert.ok(logs.every((line) => !line.includes('secret-key')), 'the stream key never reaches the log');
  assert.equal(calls.videoConfigs, 1);
  assert.equal(calls.audioConfigs, 1);
  assert.deepEqual(calls.video[0], { t: 100.25, key: true }, 'the first video frame is the session start');
  assert.deepEqual(calls.stills.slice(0, 4), [100.25, 101.25, 102.25, 103.25], 'one still a second from the session start');
  const videoTimes = new Set(calls.video.map((v) => v.t));
  for (const t of calls.stills) assert.ok(videoTimes.has(t), `still at ${t} is a frame Mux received at the same t`);
  assert.ok(calls.audio.every((t) => t >= 100.25), 'no audio before the first video frame');
  assert.ok(calls.audio.length >= 150, `3.5 s of 48 kHz AAC is about 164 frames, got ${calls.audio.length}`);
  const lastVideo = Math.max(...videoTimes);
  assert.ok(Math.abs(result.endSeconds! - (lastVideo + 1 / 30)) < 0.002, `the session ends one frame after ${lastVideo}: ${result.endSeconds}`);
  assert.ok(Math.abs(calls.audio.at(-1)! - result.endSeconds!) < 0.1, 'audio and video end together');
});

test('a Caprid failure stops the feed for the session while Mux keeps the whole source', async () => {
  const { feed, calls } = recordingFeed();
  feed.audioConfig = () => {
    throw new Error('not AAC-LC');
  };
  const { relayPort, mux, logs, session } = await startSession(feed);
  const source = pushSource(relayPort, 3.5);
  const [result] = await Promise.all([session, once(source, 'close'), mux.closed]);

  assert.match(String(result.failure), /not AAC-LC/);
  assert.equal(result.exit, 'code 0', 'ffmpeg ran until the source left');
  assert.ok(mux.videoFrames() >= 100, `3.5 s at 30 fps reached Mux, got ${mux.videoFrames()} frames`);
  assert.equal(calls.audio.length, 0);
  assert.equal(logs.filter((line) => line.includes('feed stopped')).length, 1);
});

test('a source that goes silent without closing its connection ends the session', async () => {
  const { feed, calls } = recordingFeed();
  const cleanup = new AbortController();
  const { relayPort, mux, logs, session } = await startSession(feed, { sourceSilenceMs: 1500, signal: cleanup.signal });
  const source = pushSource(relayPort, 60);
  try {
    const deadline = Date.now() + 10_000;
    while (calls.stills.length === 0 && Date.now() < deadline) await sleep(100);
    assert.ok(calls.stills.length > 0, 'the source connected');
    source.kill('SIGSTOP');
    const ended = await Promise.race([session.then(() => true), sleep(6000).then(() => false)]);
    assert.ok(ended, 'the session ended within 6 s of the source going silent');
    assert.ok(logs.some((line) => line.includes('sent nothing')));
  } finally {
    cleanup.abort();
    source.kill('SIGKILL');
    mux.process.kill('SIGKILL');
    await session;
  }
});

test('a session asked to stop before it starts stops at once', async () => {
  const { feed } = recordingFeed();
  const shutdown = new AbortController();
  shutdown.abort();
  const startedAt = Date.now();
  const { mux, session } = await startSession(feed, { signal: shutdown.signal });
  const result = await session;
  mux.process.kill('SIGKILL');
  assert.equal(result.connected, false);
  assert.ok(Date.now() - startedAt < 3000, `stopped after ${Date.now() - startedAt} ms`);
});
