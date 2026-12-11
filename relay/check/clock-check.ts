// Find where the relay's stills sit on Mux's timeline, using the active asset's thumbnails.
//   node relay/check/clock-check.ts --backend http://127.0.0.1:PORT --game test-relay --stills DIR --at 20,40 [--tolerance 0.1]
// DIR holds the stills relay/check/feed-check.ts saved. For each time it takes the still nearest it and fetches Mux
// thumbnails a few frames either side of that still's t. The thumbnail most like the still (by SSIM) is the frame Mux
// has there, and its distance from the still's t is the clock error, which must be within --tolerance seconds.
// DIR/clock-<at>.jpg shows the still on the left and the best thumbnail on the right, so the burned-in push labels
// can be read too.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { GAME_ID_PATTERN } from '../../shared/config.ts';
import { fetchGame } from '../src/backend.ts';

const SEARCH_FRAMES = 6;

const { values } = parseArgs({
  options: {
    backend: { type: 'string' },
    game: { type: 'string' },
    stills: { type: 'string' },
    at: { type: 'string' },
    tolerance: { type: 'string', default: '0.1' },
    fps: { type: 'string', default: '30' },
  },
});
const times = (values.at ?? '').split(',').filter(Boolean).map(Number);
const tolerance = Number(values.tolerance);
const fps = Number(values.fps);
if (!values.backend || !GAME_ID_PATTERN.test(values.game ?? '') || !values.stills || times.length === 0 || times.some(isNaN) || !(tolerance > 0) || !(fps > 0)) {
  console.error('usage: node relay/check/clock-check.ts --backend URL --game GAME_ID --stills DIR --at 20,40 [--tolerance 0.1] [--fps 30]');
  process.exit(2);
}
const dir = values.stills;

const game = await fetchGame(values.backend, values.game!);
if (!game.dvrPlaybackId) throw new Error(`game ${game.gameId} has no active asset playback ID: is the stream still live?`);
const playbackId = game.dvrPlaybackId;
const saved = readdirSync(dir).flatMap((name) => {
  const match = /^still-(-?\d+\.\d{3})\.jpg$/.exec(name);
  return match ? [{ t: Number(match[1]), path: join(dir, name) }] : [];
});

let failed = false;
for (const at of times) {
  const still = saved.reduce<(typeof saved)[number] | undefined>((best, s) => (!best || Math.abs(s.t - at) < Math.abs(best.t - at) ? s : best), undefined);
  if (!still || Math.abs(still.t - at) > 0.5) {
    console.log(`FAIL no saved still within 0.5 s of ${at}`);
    failed = true;
    continue;
  }
  const offsets = Array.from({ length: 2 * SEARCH_FRAMES + 1 }, (_, i) => Math.round(((i - SEARCH_FRAMES) / fps) * 1000) / 1000);
  const candidates = await Promise.all(
    offsets.filter((offset) => still.t + offset >= 0).map(async (offset) => {
      const time = Math.round((still.t + offset) * 1000) / 1000;
      const path = join(dir, `mux-${time.toFixed(3)}.jpg`);
      const res = await fetch(`https://image.mux.com/${playbackId}/thumbnail.jpg?time=${time}&width=640`);
      if (!res.ok) throw new Error(`Mux thumbnail at ${time} returned ${res.status}`);
      writeFileSync(path, Buffer.from(await res.arrayBuffer()));
      return { offset, path, ssim: ssim(still.path, path) };
    }),
  );
  const best = candidates.reduce((a, b) => (b.ssim > a.ssim || (b.ssim === a.ssim && Math.abs(b.offset) < Math.abs(a.offset)) ? b : a));
  const pair = join(dir, `clock-${at}.jpg`);
  execFileSync('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-y', '-i', still.path, '-i', best.path,
    '-filter_complex', '[0]scale=640:360[a];[1]scale=640:360[b];[a][b]hstack', '-frames:v', '1', '-update', '1', pair,
  ]);
  const ok = Math.abs(best.offset) <= tolerance;
  failed ||= !ok;
  console.log(`${ok ? 'PASS' : 'FAIL'} still t ${still.t}: Mux has that frame at ${best.offset >= 0 ? '+' : ''}${best.offset} s (SSIM ${best.ssim}), tolerance ${tolerance} s; ${pair}`);
  console.log(`  SSIM by offset: ${candidates.map((c) => `${c.offset}:${c.ssim.toFixed(4)}`).join(' ')}`);
}
process.exit(failed ? 1 : 0);

function ssim(a: string, b: string): number {
  const run = spawnSync('ffmpeg', [
    '-nostdin', '-hide_banner', '-i', a, '-i', b,
    '-lavfi', '[0]scale=640:360,format=gray[a];[1]scale=640:360,format=gray[b];[a][b]ssim', '-f', 'null', '-',
  ], { encoding: 'utf8' });
  const match = /All:([\d.]+)/.exec(run.stderr);
  if (!match) throw new Error(`no SSIM for ${a} and ${b}: ${run.stderr.slice(-200)}`);
  return Number(match[1]);
}
