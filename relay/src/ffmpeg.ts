import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

export type FfmpegPlan = {
  listenUrl: string;
  muxUrl: string;
  stills: { perSecond: number; width: number; height: number };
};

export const AV_PIPE_FD = 3;
export const STILLS_PIPE_FD = 4;

export function ffmpegArgs(plan: FfmpegPlan): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'warning',
    '-listen',
    '1',
    '-i',
    plan.listenUrl,
    ...avOutputArgs(plan.muxUrl),
    ...avOutputArgs(`pipe:${AV_PIPE_FD}`),
    ...stillsOutputArgs(plan.stills, `pipe:${STILLS_PIPE_FD}`),
  ];
}

/** Mux's output and the relay's own copy share these arguments, so the relay reads exactly the frames Mux records. */
export function avOutputArgs(target: string): string[] {
  return ['-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-flush_packets', '1', '-flvflags', 'no_duration_filesize', '-f', 'flv', target];
}

/**
 * The first frame, then the first frame of each 1/perSecond bucket after it, as JPEG in SMJPEG, which keeps each
 * frame's PTS. The demuxer's time base keeps that PTS to the millisecond instead of rounding it to the frame rate.
 */
export function stillsOutputArgs(stills: FfmpegPlan['stills'], target: string): string[] {
  const bucket = (time: string) => `floor((${time}-start_t)*${stills.perSecond})`;
  const select = `select='eq(n\\,0)+gte(${bucket('t')}\\,${bucket('prev_selected_t')}+1)'`;
  return [
    '-map',
    '0:v:0',
    '-vf',
    `${select},scale=${stills.width}:${stills.height}`,
    '-fps_mode',
    'passthrough',
    '-enc_time_base:v',
    'demux',
    '-c:v',
    'mjpeg',
    '-q:v',
    '3',
    '-flush_packets',
    '1',
    '-f',
    'smjpeg',
    target,
  ];
}

export function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, secret) => (secret ? out.split(secret).join('[redacted]') : out), text);
}

export type FfmpegProcess = {
  av: Readable;
  stills: Readable;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>;
  stop(): void;
};

/** Start ffmpeg. Its arguments hold the stream key, so they are never logged, and every stderr line is redacted. */
export function startFfmpeg(args: string[], secrets: readonly string[], log: (line: string) => void): FfmpegProcess {
  const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  createInterface({ input: child.stderr! }).on('line', (line) => log(`ffmpeg: ${redact(line, secrets)}`));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
    child.once('error', (error) => resolve({ code: null, signal: null, error }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return {
    av: child.stdio[AV_PIPE_FD] as Readable,
    stills: child.stdio[STILLS_PIPE_FD] as Readable,
    exited,
    stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    },
  };
}
