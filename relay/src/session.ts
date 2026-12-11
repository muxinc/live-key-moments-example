import type { Readable } from 'node:stream';
import type { Feed } from './feed.ts';
import { startFfmpeg } from './ffmpeg.ts';
import { type FlvPacket, createFlvReader } from './flv.ts';
import { createSmjpegReader } from './smjpeg.ts';
import { type PipeClock, createPipeClock, createVideoEnd } from './timeline.ts';

const SOURCE_SILENCE_MS = 10_000;

export type SessionResult = {
  connected: boolean;
  /** Where the session's last video frame ended on the asset, which is where Mux appends the next session. */
  endSeconds: number | undefined;
  exit: string;
  /** Why the Caprid feed stopped early. Mux kept receiving the source regardless. */
  failure?: unknown;
};

/**
 * One RTMP connection: ffmpeg listens, the source connects, ffmpeg writes Mux and both pipes until the source leaves.
 * `startSeconds` runs once, when the first bytes arrive, because that is the moment of the (re)connect. Frames that
 * arrive while it runs wait in memory, and a pipe whose Caprid side fails keeps draining, so ffmpeg never blocks on
 * the relay and Mux never stalls.
 */
export async function runSession(options: {
  args: string[];
  secrets: string[];
  startSeconds: () => Promise<number>;
  feed: Feed;
  log: (line: string) => void;
  signal: AbortSignal;
  sourceSilenceMs?: number;
}): Promise<SessionResult> {
  const { feed } = options;
  const silenceMs = options.sourceSilenceMs ?? SOURCE_SILENCE_MS;
  const ffmpeg = startFfmpeg(options.args, options.secrets, options.log);
  const stopOnAbort = () => ffmpeg.stop();
  if (options.signal.aborted) stopOnAbort();
  else options.signal.addEventListener('abort', stopOnAbort, { once: true });

  let start: Promise<number> | undefined;
  let failure: unknown;
  const videoEnd = createVideoEnd();
  const fail = (error: unknown) => {
    if (failure !== undefined) return;
    failure = error;
    options.log(`caprid: feed stopped for this session (${error instanceof Error ? error.message : String(error)}); Mux keeps the source`);
  };

  function consume<T>(pipe: Readable, reader: { push(chunk: Uint8Array): T[] }, handle: (clock: PipeClock, item: T) => void) {
    let clock: PipeClock | undefined;
    let waitingForStart = false;
    const waiting: T[] = [];
    const deliver = (item: T) => {
      if (failure !== undefined) return;
      try {
        handle(clock!, item);
      } catch (error) {
        fail(error);
      }
    };
    pipe.on('error', fail);
    pipe.on('data', (chunk: Buffer) => {
      if (failure !== undefined) return;
      let items: T[];
      try {
        items = reader.push(chunk);
      } catch (error) {
        fail(error);
        return;
      }
      if (clock) return items.forEach(deliver);
      waiting.push(...items);
      if (waitingForStart) return;
      waitingForStart = true;
      start ??= options.startSeconds();
      start.then((seconds) => {
        clock = createPipeClock(seconds);
        waiting.splice(0).forEach(deliver);
      }, fail);
    });
  }

  // ffmpeg has no read timeout on its RTMP listener, so a source that vanishes without closing the connection would
  // hold the session, and refuse the source's reconnect, forever.
  let silence: NodeJS.Timeout | undefined;
  ffmpeg.av.on('data', () => {
    clearTimeout(silence);
    silence = setTimeout(() => {
      options.log(`source sent nothing for ${silenceMs / 1000} s, so the session ends and the listener restarts`);
      ffmpeg.stop();
    }, silenceMs);
  });

  consume(ffmpeg.av, createFlvReader(), (clock, packet: FlvPacket) => {
    switch (packet.kind) {
      case 'video-config':
        return feed.videoConfig(packet.avcC);
      case 'audio-config':
        return feed.audioConfig(packet.audioSpecificConfig);
      case 'video': {
        const t = clock.video(packet.ptsMs);
        videoEnd.add(t);
        return feed.video(t, packet.key, packet.avcc);
      }
      case 'audio': {
        const t = clock.audio(packet.ptsMs);
        if (t !== undefined) feed.audio(t, packet.frame);
        return;
      }
    }
  });
  consume(ffmpeg.stills, createSmjpegReader(), (clock, frame) => feed.still(clock.video(frame.ptsMs), frame.jpeg));

  const exited = await ffmpeg.exited;
  clearTimeout(silence);
  options.signal.removeEventListener('abort', stopOnAbort);
  return {
    connected: start !== undefined,
    endSeconds: videoEnd.seconds(),
    exit: exited.error ? exited.error.message : `code ${exited.code}${exited.signal ? `, ${exited.signal}` : ''}`,
    failure,
  };
}
