import { spawn } from 'node:child_process';

// ESPN's score bar, as fractions of the frame: the away score (left) and the home score (right).
export const SCORE_REGIONS = [
  { name: 'away', x: 0.372, w: 0.071, y: 0.889, h: 0.037 },
  { name: 'home', x: 0.513, w: 0.068, y: 0.889, h: 0.037 },
] as const;

export const REGION_PIXELS = { width: 48, height: 16 };
export type ScoreVectors = Uint8Array[];

export function regionFilter(region: (typeof SCORE_REGIONS)[number]): string {
  return `crop=iw*${region.w}:ih*${region.h}:iw*${region.x}:ih*${region.y},scale=${REGION_PIXELS.width}:${REGION_PIXELS.height}:flags=area,format=gray`;
}

export function readScoreRegions(jpeg: Uint8Array): Promise<ScoreVectors> {
  return Promise.all(SCORE_REGIONS.map((region) => extract(jpeg, regionFilter(region))));
}

function extract(jpeg: Uint8Array, filter: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-i', 'pipe:0', '-vf', filter, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1']);
    const chunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', reject);
    child.on('close', () => {
      const out = Buffer.concat(chunks);
      if (out.length === REGION_PIXELS.width * REGION_PIXELS.height) resolve(new Uint8Array(out));
      else reject(new Error(`score region came back as ${out.length} bytes`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(jpeg);
  });
}

export function regionDifference(a: Uint8Array, b: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += Math.abs(a[i]! - b[i]!);
  return total / a.length;
}

// The share of pixels that moved by more than PIXEL_STEP gray levels. The mean difference is the wrong
// measure: a one-digit change (6 to 9, or 2 to 5) moves the mean by only 4 to 13 gray levels, about the
// size of jpeg noise on a bar with a lot of text, but it moves 4 to 10 percent of the pixels by far more
// than the noise does (noise moves none by more than 40 on a steady bar).
export const PIXEL_STEP = 40;
export function changedShare(a: Uint8Array, b: Uint8Array): number {
  let moved = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > PIXEL_STEP) moved++;
  return moved / a.length;
}

// Shares are fractions of the region's pixels: more than 1.5 percent moved means different, up to 1.5 percent means the same.
export type ScoreWatcherOptions = { lookbackSeconds: number; changeShare: number; steadyShare: number };
export const defaultScoreWatcherOptions: ScoreWatcherOptions = { lookbackSeconds: 3, changeShare: 0.015, steadyShare: 0.015 };

// Fires when a score region differs from its value about lookbackSeconds earlier and has stayed the
// same for two stills in a row, so a replay graphic that flickers over the bar does not count.
// It returns the time of the first still that showed the new value, and fires once per new value.
export class ScoreWatcher {
  private readonly options: ScoreWatcherOptions;
  private history: { t: number; vectors: ScoreVectors }[] = [];
  private readonly fired: (Uint8Array | undefined)[] = [];

  constructor(options: ScoreWatcherOptions = defaultScoreWatcherOptions) {
    this.options = options;
  }

  push(t: number, vectors: ScoreVectors): number | null {
    const { lookbackSeconds, changeShare, steadyShare } = this.options;
    this.history.push({ t, vectors });
    this.history = this.history.filter((h) => h.t >= t - lookbackSeconds - 5);
    const previous = this.history.at(-2);
    const reference = [...this.history].reverse().find((h) => h.t <= t - lookbackSeconds);
    if (!previous || !reference) return null;
    for (let i = 0; i < vectors.length; i++) {
      const now = vectors[i]!;
      if (changedShare(previous.vectors[i]!, now) > steadyShare) continue;
      if (changedShare(reference.vectors[i]!, now) <= changeShare) continue;
      const already = this.fired[i];
      if (already && changedShare(already, now) <= changeShare) continue;
      this.fired[i] = now;
      const first = this.history.find((h) => h.t > reference.t && changedShare(reference.vectors[i]!, h.vectors[i]!) > changeShare);
      return first?.t ?? t;
    }
    return null;
  }
}
