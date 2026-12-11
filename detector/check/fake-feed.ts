// Publishes stream, stills and audio on games/<game>/feed from a local video file, to the contract in docs/plan.md.
//   scripts/keychain-env.sh node detector/check/fake-feed.ts --file /path/test.flv [--game test-detector] [--seconds 120]
// ffmpeg's -re paces both outputs in real time. Stills are 640x360 JPEG at the rate in StreamInfo,
// audio is one raw AAC frame per object, and both carry t measured from the file's start.
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { connectSupervisedPublisher } from '@caprid/relay/node';
import { createDocumentService } from '@caprid/relay/media';
import { locProperties, locTrackProperties } from '@caprid/moq-media';
import { config, feedPath, toNamespace } from '../../shared/config.ts';
import { mintCapridToken } from '../../shared/caprid-token.ts';
import type { StreamInfo } from '../../shared/messages.ts';
import { encodeStill } from '../../shared/stills.ts';

const { values } = parseArgs({
  options: { file: { type: 'string' }, game: { type: 'string', default: config.testGames.detector }, seconds: { type: 'string', default: '120' } },
});
if (!values.file) throw new Error('usage: fake-feed.ts --file VIDEO [--game GAME] [--seconds N]');
const game = values.game!;
const seconds = Number(values.seconds);
const path = feedPath(game);
const { width, height, perSecond } = config.stills;

const publisher = await connectSupervisedPublisher({
  namespace: toNamespace(path),
  getToken: async () => {
    const { token, expiresAt } = await mintCapridToken({ publish: [path] }, 600);
    return { token, expiresAt: new Date(expiresAt) };
  },
});
const info: StreamInfo = {
  schema: 1,
  gameId: game,
  relayStartedAt: new Date().toISOString(),
  timeOriginUs: Date.now() * 1000,
  stills: { perSecond, width, height },
  audio: { codec: 'mp4a.40.2', sampleRate: 48000, channels: 2, audioSpecificConfig: 'EZA=' },
};
const streamService = createDocumentService(publisher.registerTrack({ track: config.caprid.tracks.stream }));
streamService.update(new TextEncoder().encode(JSON.stringify(info)));
const abort = new AbortController();
streamService.serve({ signal: abort.signal }).catch(() => {});
const stills = publisher.registerTrack({ track: config.caprid.tracks.stills });
const audio = publisher.registerTrack({ track: config.caprid.tracks.audio, trackProperties: locTrackProperties() });

const log = (message: string) => console.error(`${new Date().toISOString()} fake-feed ${message}`);
const counts = { stills: 0, audio: 0, failed: 0 };
// A track takes one write at a time, so each track gets its own queue.
function queue() {
  let chain: Promise<void> = Promise.resolve();
  const push = (item: () => Promise<void>) => {
    chain = chain.then(item).catch(() => void counts.failed++);
    return chain;
  };
  return push;
}
const sendStill = queue();
const sendAudio = queue();

const ffmpegArgs = ['-hide_banner', '-loglevel', 'error', '-re', '-i', values.file, '-t', String(seconds)];
const stillProc = spawn('ffmpeg', [...ffmpegArgs, '-an', '-vf', `fps=${perSecond},scale=${width}:${height}`, '-q:v', '5', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1']);
const audioProc = spawn('ffmpeg', [...ffmpegArgs, '-vn', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-f', 'adts', 'pipe:1']);
for (const proc of [stillProc, audioProc]) proc.stderr.on('data', (d: Buffer) => log(`ffmpeg ${d.toString().trim()}`));

let jpegBuffer = Buffer.alloc(0);
stillProc.stdout.on('data', (chunk: Buffer) => {
  jpegBuffer = Buffer.concat([jpegBuffer, chunk]);
  for (let end = jpegBuffer.indexOf(Buffer.from([0xff, 0xd9])); end !== -1; end = jpegBuffer.indexOf(Buffer.from([0xff, 0xd9]))) {
    const jpeg = jpegBuffer.subarray(0, end + 2);
    jpegBuffer = jpegBuffer.subarray(end + 2);
    const seq = counts.stills++;
    sendStill(() => stills.write(encodeStill({ t: seq / perSecond, seq, width, height }, jpeg)));
  }
});

let adtsBuffer = Buffer.alloc(0);
stillProc.on('exit', () => log(`stills done: ${counts.stills}`));
audioProc.stdout.on('data', (chunk: Buffer) => {
  adtsBuffer = Buffer.concat([adtsBuffer, chunk]);
  while (adtsBuffer.length >= 7) {
    const length = ((adtsBuffer[3]! & 3) << 11) | (adtsBuffer[4]! << 3) | (adtsBuffer[5]! >> 5);
    if (adtsBuffer.length < length) break;
    const frame = adtsBuffer.subarray(7, length);
    adtsBuffer = adtsBuffer.subarray(length);
    const t = (counts.audio++ * 1024) / 48000;
    const us = Math.round(info.timeOriginUs + t * 1e6);
    sendAudio(() => audio.write(frame, { properties: locProperties(us) }));
  }
});
audioProc.on('exit', async () => {
  await sendAudio(async () => {});
  log(`audio done: ${counts.audio} frames, ${counts.failed} writes failed`);
  await new Promise((r) => setTimeout(r, 2000));
  abort.abort();
  await publisher.close();
  process.exit(0);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stillProc.kill();
    audioProc.kill();
  });
}
log(`publishing ${path} for ${seconds} s`);
