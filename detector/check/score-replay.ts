// Replays every still of a video through the score trigger alone (no model calls, no Caprid) and
// compares each fire with the score changes found by an independent reading of the same regions.
//   node detector/check/score-replay.ts --file VIDEO --dir SCRATCH [--seconds 600] [--truth check/score-changes-judgment.json]
// With --truth, the score changes come from that file (read by eye) instead of the automatic reading, which
// also counts graphics and a bar that disappears and returns as changes.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { config } from '../../shared/config.ts';
import { ScoreWatcher, SCORE_REGIONS, readScoreRegions, changedShare, type ScoreVectors } from '../src/score.ts';

const { values } = parseArgs({ options: { file: { type: 'string' }, seconds: { type: 'string', default: '600' }, dir: { type: 'string' }, truth: { type: 'string' } } });
if (!values.file || !values.dir) throw new Error('usage: score-replay.ts --file VIDEO --dir EMPTY_SCRATCH_DIR [--seconds N]');
const { perSecond, width, height } = config.stills;
mkdirSync(values.dir, { recursive: true });
const made = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-t', values.seconds!, '-i', values.file, '-an', '-vf', `fps=${perSecond},scale=${width}:${height}`, '-q:v', '5', `${values.dir}/%04d.jpg`], { stdio: 'inherit' });
if (made.status !== 0) throw new Error('ffmpeg failed');
const files = readdirSync(values.dir).filter((f) => f.endsWith('.jpg')).sort();

const vectors: ScoreVectors[] = [];
for (let i = 0; i < files.length; i += 10) {
  vectors.push(...(await Promise.all(files.slice(i, i + 10).map((f) => readScoreRegions(readFileSync(`${values.dir}/${f}`))))));
}

// The trigger under test, fed every still in order.
const watcher = new ScoreWatcher();
const fires: number[] = [];
vectors.forEach((v, t) => {
  const at = watcher.push(t / perSecond, v);
  if (at !== null) fires.push(t / perSecond);
});

// The reference: split each region's series into steady runs (every still within 1.5 percent of the run's
// first), keep runs of 4 stills or more, and call it a change where two kept runs differ by more than 1.5 percent.
const MIN_RUN = 4;
const changes: { region: string; t: number }[] = [];
SCORE_REGIONS.forEach((region, r) => {
  const runs: { start: number; end: number }[] = [];
  let start = 0;
  for (let t = 1; t <= vectors.length; t++) {
    if (t === vectors.length || changedShare(vectors[start]![r]!, vectors[t]![r]!) > 0.015) {
      runs.push({ start, end: t - 1 });
      start = t;
    }
  }
  const kept = runs.filter((run) => run.end - run.start + 1 >= MIN_RUN);
  for (let k = 1; k < kept.length; k++) {
    if (changedShare(vectors[kept[k - 1]!.start]![r]!, vectors[kept[k]!.start]![r]!) > 0.015) changes.push({ region: region.name, t: kept[k]!.start });
  }
});
if (values.truth) {
  const truth = JSON.parse(readFileSync(values.truth, 'utf8')) as { changes: { t: number }[] };
  changes.length = 0;
  for (const c of truth.changes) changes.push({ region: 'by eye', t: c.t });
}
changes.sort((a, b) => a.t - b.t);

const WINDOW = 8; // a fire counts for a change if it lands from the change's first still to 8 s after
const missed = changes.filter((c) => !fires.some((f) => f >= c.t - 1 && f <= c.t + WINDOW));
const stray = fires.filter((f) => !changes.some((c) => f >= c.t - 1 && f <= c.t + WINDOW));
console.log(`stills replayed: ${vectors.length}`);
console.log(`score changes (${changes.length}): ${changes.map((c) => `${c.t}(${c.region})`).join(' ')}`);
console.log(`trigger fires (${fires.length}): ${fires.join(' ')}`);
console.log(`changes with no fire (${missed.length}): ${missed.map((c) => `${c.t}(${c.region})`).join(' ') || 'none'}`);
console.log(`fires outside any change (${stray.length}): ${stray.join(' ') || 'none'}`);
process.exitCode = missed.length === 0 ? 0 : 1;
