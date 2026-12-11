import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { stillsOutputArgs } from './ffmpeg.ts';
import { type SmjpegFrame, createSmjpegReader } from './smjpeg.ts';

function stillsFrom(source: string, perSecond: number): SmjpegFrame[] {
  const bytes = execFileSync('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', source, ...stillsOutputArgs({ perSecond, width: 640, height: 360 }, '-'),
  ]);
  const reader = createSmjpegReader();
  const frames: SmjpegFrame[] = [];
  for (let i = 0; i < bytes.length; i += 1000) frames.push(...reader.push(bytes.subarray(i, i + 1000)));
  return frames;
}

function jpegSize(jpeg: Uint8Array): { width: number; height: number } {
  for (let i = 2; i < jpeg.length; ) {
    const marker = (jpeg[i] << 8) | jpeg[i + 1];
    const length = (jpeg[i + 2] << 8) | jpeg[i + 3];
    if (marker >= 0xffc0 && marker <= 0xffc3) return { height: (jpeg[i + 5] << 8) | jpeg[i + 6], width: (jpeg[i + 7] << 8) | jpeg[i + 8] };
    i += 2 + length;
  }
  throw new Error('no SOF marker');
}

test('stills are 640x360 JPEGs one second apart, each with its source PTS', () => {
  const frames = stillsFrom('testsrc2=size=1280x720:rate=30:duration=3.5', 1);
  assert.deepEqual(frames.map((f) => f.ptsMs), [0, 1000, 2000, 3000]);
  for (const { jpeg } of frames) {
    assert.deepEqual([jpeg[0], jpeg[1], jpeg.at(-2), jpeg.at(-1)], [0xff, 0xd8, 0xff, 0xd9]);
    assert.deepEqual(jpegSize(jpeg), { width: 640, height: 360 });
  }
});

test('stills follow --stills-per-second and keep the millisecond PTS of a 29.97 fps source', () => {
  const frames = stillsFrom('testsrc2=size=640x360:rate=30000/1001:duration=2.2', 4);
  assert.equal(frames.length, 9);
  const expected = [0, 250, 500, 751, 1001, 1251, 1502, 1752, 2002];
  frames.forEach((f, i) => assert.ok(Math.abs(f.ptsMs - expected[i]) <= 34, `still ${i} at ${f.ptsMs} ms, near ${expected[i]}`));
  assert.ok(frames.some((f) => f.ptsMs % 1000 !== 0 && f.ptsMs % 250 !== 0), 'PTS is not rounded to the stills rate');
});
