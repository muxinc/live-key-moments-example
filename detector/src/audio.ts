import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { LoudnessSample } from './trigger.ts';

const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

export type AacConfig = { objectType: number; sampleRateIndex: number; channels: number; sampleRate: number };

export function parseAudioSpecificConfig(base64: string): AacConfig {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length < 2) throw new Error('audioSpecificConfig is too short');
  const objectType = bytes[0]! >> 3;
  const sampleRateIndex = ((bytes[0]! & 0x07) << 1) | (bytes[1]! >> 7);
  const channels = (bytes[1]! >> 3) & 0x0f;
  const sampleRate = SAMPLE_RATES[sampleRateIndex];
  if (sampleRate === undefined) throw new Error(`unsupported sample rate index ${sampleRateIndex}`);
  return { objectType, sampleRateIndex, channels, sampleRate };
}

export function adtsFrame(config: AacConfig, frame: Uint8Array): Uint8Array {
  const length = frame.length + 7;
  const header = Buffer.alloc(7);
  header[0] = 0xff;
  header[1] = 0xf1;
  header[2] = ((config.objectType - 1) << 6) | (config.sampleRateIndex << 2) | (config.channels >> 2);
  header[3] = ((config.channels & 3) << 6) | (length >> 11);
  header[4] = (length >> 3) & 0xff;
  header[5] = ((length & 7) << 5) | 0x1f;
  header[6] = 0xfc;
  return Buffer.concat([header, frame]);
}

export const PCM_RATE = 8000;
export const WINDOW_SECONDS = 0.5;
const WINDOW_SAMPLES = PCM_RATE * WINDOW_SECONDS;

export type WindowMeter = { push(pcm: Buffer): void };

export function createWindowMeter(startT: number, onSample: (sample: LoudnessSample) => void): WindowMeter {
  let leftover = Buffer.alloc(0);
  let window = 0;
  return {
    push(pcm) {
      const data = Buffer.concat([leftover, pcm]);
      const usable = data.length - (data.length % 2);
      let sumSquares = 0;
      let count = 0;
      for (let i = 0; i < usable; i += 2) {
        const sample = data.readInt16LE(i) / 32768;
        sumSquares += sample * sample;
        if (++count === WINDOW_SAMPLES) {
          onSample({ t: startT + (window + 1) * WINDOW_SECONDS, rms: Math.sqrt(sumSquares / count) });
          window++;
          sumSquares = 0;
          count = 0;
        }
      }
      // a partial window is recomputed from its raw bytes once more arrives
      leftover = data.subarray(usable - count * 2);
    },
  };
}

// Feeds AAC frames through ffmpeg to 8 kHz mono PCM and reports the RMS of each half second.
// A gap in the frames' times restarts ffmpeg so the report times stay true.
export class AudioLevels {
  private readonly config: AacConfig;
  private readonly onSample: (sample: LoudnessSample) => void;
  private ffmpeg: ChildProcessWithoutNullStreams | null = null;
  private expectedT = 0;
  private readonly frameSeconds: number;

  constructor(audioSpecificConfig: string, onSample: (sample: LoudnessSample) => void) {
    this.config = parseAudioSpecificConfig(audioSpecificConfig);
    this.onSample = onSample;
    this.frameSeconds = 1024 / this.config.sampleRate;
  }

  push(t: number, frame: Uint8Array): void {
    if (!this.ffmpeg || Math.abs(t - this.expectedT) > this.frameSeconds * 1.5) this.restart(t);
    this.expectedT = t + this.frameSeconds;
    this.ffmpeg!.stdin.write(adtsFrame(this.config, frame));
  }

  private restart(t: number): void {
    this.stop();
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'aac', '-i', 'pipe:0', '-ac', '1', '-ar', String(PCM_RATE), '-f', 's16le', 'pipe:1']);
    const meter = createWindowMeter(t, this.onSample);
    child.stdout.on('data', (pcm: Buffer) => meter.push(pcm));
    child.stderr.on('data', (d: Buffer) => console.error(`ffmpeg: ${d.toString().trim()}`));
    child.stdin.on('error', () => {});
    this.ffmpeg = child;
  }

  stop(): void {
    this.ffmpeg?.stdin.end();
    this.ffmpeg = null;
  }
}
