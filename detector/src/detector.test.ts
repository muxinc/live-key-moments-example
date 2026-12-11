import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adtsFrame, createWindowMeter, parseAudioSpecificConfig } from './audio.ts';
import { SYSTEM_PROMPT, buildUserContent, framesForCall, describeReported, describeScoreboard, selectWindow } from './prompt.ts';
import { ANSWER_SCHEMA, AnswerError, parseAnswer } from './schema.ts';
import { ScoreWatcher, changedShare, regionDifference } from './score.ts';
import { ReportedList } from './reported.ts';
import { postUntilAnswered } from './post.ts';
import { StreamInfoError, parseStreamInfo } from './streaminfo.ts';
import { createLoudnessTrigger, dueCall, windowEnd } from './trigger.ts';

const quiet = (t: number) => ({ t, rms: 0.035 });
const loud = (t: number) => ({ t, rms: 0.55 });

test('the trigger fires on a loud burst and reports when it began', () => {
  const trigger = createLoudnessTrigger();
  const fired: number[] = [];
  for (let t = 0.5; t <= 100; t += 0.5) {
    const inBurst = (t > 30 && t <= 32) || (t > 60 && t <= 62);
    const at = trigger.push(inBurst ? loud(t) : quiet(t));
    if (at !== null) fired.push(at);
  }
  assert.deepEqual(fired, [30.5, 60.5]);
});

test('the trigger ignores a steady tone and a blip shorter than the hold', () => {
  const trigger = createLoudnessTrigger();
  for (let t = 0.5; t < 40; t += 0.5) assert.equal(trigger.push(quiet(t)), null);
  assert.equal(trigger.push(loud(40)), null);
  assert.equal(trigger.push(quiet(40.5)), null);
});

test('after a long loud stretch the baseline does not make it fire again inside the cooldown', () => {
  const trigger = createLoudnessTrigger();
  let fires = 0;
  for (let t = 0.5; t < 8; t += 0.5) if (trigger.push(loud(t)) !== null) fires++;
  assert.equal(fires, 1);
});

test('a call is due once the stills pass the settle time, and not inside the cooldown', () => {
  assert.equal(dueCall(null, 100, -Infinity, 2, 8), false);
  assert.equal(dueCall({ triggeredAt: 30 }, 31, -Infinity, 2, 8), false);
  assert.equal(dueCall({ triggeredAt: 30 }, 32, -Infinity, 2, 8), true);
  assert.equal(dueCall({ triggeredAt: 30 }, 32, 28, 2, 8), false);
});

test('ADTS headers carry the config and the frame length', () => {
  const config = parseAudioSpecificConfig('EZA=');
  assert.deepEqual(config, { objectType: 2, sampleRateIndex: 3, channels: 2, sampleRate: 48000 });
  const frame = adtsFrame(config, new Uint8Array(100));
  assert.equal(frame.length, 107);
  assert.deepEqual([...frame.subarray(0, 7)], [0xff, 0xf1, 0x4c, 0x80, 0x0d, 0x7f, 0xfc]);
  assert.throws(() => parseAudioSpecificConfig('AA=='), /too short/);
});

test('the window meter reports one RMS per half second at the right time', () => {
  const samples: { t: number; rms: number }[] = [];
  const meter = createWindowMeter(10, (s) => samples.push(s));
  const pcm = Buffer.alloc(8000 * 2 * 1.25);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(i < 4000 ? 16384 : 0, i * 2);
  meter.push(pcm.subarray(0, 3001));
  meter.push(pcm.subarray(3001));
  assert.deepEqual(samples.map((s) => s.t), [10.5, 11]);
  assert.ok(Math.abs(samples[0]!.rms - 0.5) < 1e-6);
  assert.equal(samples[1]!.rms, 0);
});

const game = { home: 'Home', away: 'Away' };
const jpeg = new Uint8Array([1, 2, 3]);

test('the model input follows the prompt: header, then each frame labelled with its time', () => {
  const content = buildUserContent({
    game,
    scoreboard: { home: 57, away: 56, period: 2, clock: '2:48' },
    reported: [{ type: 'dunk', startTime: 1841, endTime: 1853 }],
    frames: [{ t: 1835, jpeg }, { t: 1836, jpeg }],
  });
  assert.equal(
    (content[0] as { text: string }).text,
    'Game: Home vs Away.\nScoreboard at the last check: Home 57, Away 56, Q2 2:48.\nAlready reported: 1841.0-1853.0 dunk.',
  );
  assert.deepEqual(content.slice(1, 3).map((b) => b.type), ['text', 'image']);
  assert.equal((content[1] as { text: string }).text, '[t=1835.0]');
  assert.equal((content[2] as { source: { data: string } }).source.data, 'AQID');
  assert.equal(content.length, 5);
  assert.equal(describeScoreboard(game, null), 'unknown');
  assert.equal(describeReported([]), 'none');
});

test('the system prompt is the one in docs/detector-prompt.md', () => {
  assert.match(SYSTEM_PROMPT, /^You watch a live basketball broadcast/);
  assert.match(SYSTEM_PROMPT, /costs the viewer's\ntrust\.$/);
});

test('the window keeps the last 20 seconds of frames in time order', () => {
  const frames = [50, 10, 30, 31, 45, 51].map((t) => ({ t }));
  assert.deepEqual(selectWindow(frames, 50, 20).map((f) => f.t), [31, 45, 50]);
});

const window = { first: 1835, last: 1855 };
const answer = (patch: object = {}) => ({
  moment: true, type: 'three_pointer', start: 1841, end: 1853, importance: 4, summary: 'Corner three',
  scoreboard: { home: 57, away: 56, period: 2, clock: '2:48' }, evidence: 'score changed', ...patch,
});

test('a moment answer becomes a DetectorCandidate', () => {
  const parsed = parseAnswer(answer(), window);
  assert.ok(parsed.moment);
  assert.deepEqual(parsed.candidate.scoreboard, { home: 57, away: 56, period: 2, clock: '2:48' });
  assert.equal(parsed.candidate.start, 1841);
});

test('a no-moment answer needs nothing else', () => {
  assert.deepEqual(parseAnswer({ moment: false, type: null, start: null }, window), { moment: false, scoreboard: null });
  const board = { home: 50, away: 48, period: 2, clock: '5:00' };
  assert.deepEqual(parseAnswer({ moment: false, scoreboard: board }, window), { moment: false, scoreboard: board }, 'a no-moment answer still reports the scoreboard');
});

test('an answer with times outside the frames, or missing fields, is refused', () => {
  assert.throws(() => parseAnswer(answer({ start: 1700 }), window), /outside the frames/);
  assert.throws(() => parseAnswer(answer({ end: 1900 }), window), AnswerError);
  assert.throws(() => parseAnswer(answer({ end: 1841 }), window), /after start/);
  assert.throws(() => parseAnswer(answer({ type: 'layup' }), window), /unknown type/);
  assert.throws(() => parseAnswer(answer({ importance: 9 }), window), /importance/);
  assert.throws(() => parseAnswer(answer({ summary: ' ' }), window), /summary/);
  assert.throws(() => parseAnswer({ moment: 'yes' }, window), /boolean/);
  assert.throws(() => parseAnswer(null, window), AnswerError);
});

test('the schema asks for every field of the candidate', () => {
  assert.deepEqual([...ANSWER_SCHEMA.required].sort(), Object.keys(ANSWER_SCHEMA.properties).sort());
});

test('the whole roster goes into the prompt, in order', () => {
  const players = Array.from({ length: 16 }, (_, i) => `P${i}`);
  const text = (buildUserContent({ game: { ...game, players }, scoreboard: null, reported: [], frames: [] })[0] as { text: string }).text;
  assert.match(text, /Roster, in priority order: P0, P1, .*, P15\.\nAlready reported/);
  const none = (buildUserContent({ game, scoreboard: null, reported: [], frames: [] })[0] as { text: string }).text;
  assert.doesNotMatch(none, /Roster/);
});

test('a digit change moves a share of the pixels, noise on a steady bar does not', () => {
  const noisy = (base: number) => Uint8Array.from({ length: 768 }, (_, i) => base + (i % 7));
  const digit = Uint8Array.from({ length: 768 }, (_, i) => (i < 40 ? 240 : 20)); // 40 of 768 pixels, 5 percent
  assert.equal(changedShare(noisy(20), noisy(22)), 0);
  assert.equal(changedShare(noisy(20), digit) > 0.04, true);
  assert.equal(regionDifference(noisy(20), digit) < 20, true, 'a small digit change barely moves the mean');
});

const moment = (start: number, end: number) => ({
  id: 'm', type: 'dunk' as const, importance: 4 as const, title: 't', summary: 's', startTime: start + 1, endTime: end + 1, source: 'robots' as const, detected: { start, end },
});

test('a posted candidate stays in the reported list until the backend publishes its moment', () => {
  const reported = new ReportedList();
  reported.post({ type: 'dunk', start: 100, end: 110 });
  assert.deepEqual(reported.list().map((r) => r.startTime), [100]);
  reported.sync([]);
  assert.deepEqual(reported.list().map((r) => r.startTime), [100], 'the backend has not finished it yet');
  reported.sync([moment(50, 60)]);
  assert.deepEqual(reported.list().map((r) => r.startTime), [51, 100]);
  reported.sync([moment(50, 60), moment(100, 110)]);
  assert.deepEqual(reported.list().map((r) => r.startTime), [51, 101], 'now the finished moment stands in for it');
});

test('a candidate POST is retried with backoff on a throw or a 5xx and stops on 2xx or 4xx', async () => {
  const outcomes: (number | Error)[] = [new Error('connection refused'), 503, 202];
  const delays: number[] = [];
  const status = await postUntilAnswered(async () => {
    const next = outcomes.shift()!;
    if (next instanceof Error) throw next;
    return next;
  }, async (ms) => void delays.push(ms), undefined, 1000, 30_000);
  assert.equal(status, 202);
  assert.deepEqual(delays, [1000, 2000]);
  assert.equal(await postUntilAnswered(async () => 400, async () => {}), 400);
  const long: number[] = [];
  let tries = 0;
  await postUntilAnswered(async () => (++tries < 8 ? 500 : 200), async (ms) => void long.push(ms), undefined, 1000, 5000);
  assert.deepEqual(long, [1000, 2000, 4000, 5000, 5000, 5000, 5000]);
});

const flat = (v: number) => new Uint8Array(192).fill(v);
const changed = () => {
  const v = flat(20);
  v.fill(240, 0, 120);
  return v;
};

test('the score watcher needs a change that holds, measured against about 3 s earlier', () => {
  const watcher = new ScoreWatcher();
  const stills: [number, Uint8Array][] = [[0, flat(20)], [1, flat(20)], [2, flat(20)], [3, flat(20)], [4, changed()], [5, changed()]];
  const fired = stills.map(([t, v]) => watcher.push(t, [v, flat(20)]));
  assert.deepEqual(fired, [null, null, null, null, null, 4]);
  assert.equal(watcher.push(6, [changed(), flat(20)]), null, 'it fires once for one new value');
});

test('a small digit change fires after a one-still animation, and so do two changes two seconds apart', () => {
  const bar = (n: number) => Uint8Array.from({ length: 768 }, (_, i) => (i >= n * 40 && i < n * 40 + 40 ? 240 : 20)); // one 40-pixel "digit" at slot n
  const graphic = new Uint8Array(768).fill(120);
  const watcher = new ScoreWatcher();
  const fired: [number, number | null][] = [];
  const feed = (t: number, v: Uint8Array) => fired.push([t, watcher.push(t, [bar(0), v])]);
  for (let t = 340; t < 355; t++) feed(t, bar(1));
  feed(355, graphic);
  for (let t = 356; t < 360; t++) feed(t, bar(2));
  feed(360, bar(3));
  feed(361, bar(3));
  assert.deepEqual(fired.filter(([, f]) => f !== null).map(([t]) => t), [357, 361], 'the first change fires one still after it settles, the second as soon as it holds');
});

test('a graphic that flickers for one still, or never settles, does not fire', () => {
  const watcher = new ScoreWatcher();
  const noise = (i: number) => flat(i % 2 ? 20 : 200);
  const fired: (number | null)[] = [];
  for (let t = 0; t < 4; t++) fired.push(watcher.push(t, [flat(20), flat(20)]));
  fired.push(watcher.push(4, [changed(), flat(20)]));
  fired.push(watcher.push(5, [flat(20), flat(20)]));
  for (let t = 6; t < 14; t++) fired.push(watcher.push(t, [noise(t), noise(t + 1)]));
  assert.deepEqual(fired.filter((f) => f !== null), []);
});

test('the stills window ends near the trigger, not at the newest still', () => {
  assert.equal(windowEnd(200, 100, 2, 3), 105);
  assert.equal(windowEnd(103, 100, 2, 3), 103);
});

test('StreamInfo is parsed, and a malformed one is refused', () => {
  const info = {
    schema: 1, gameId: 'g', relayStartedAt: 'x', timeOriginUs: 1796687255305000,
    stills: { perSecond: 1, width: 640, height: 360 },
    audio: { codec: 'mp4a.40.2', sampleRate: 48000, channels: 2, audioSpecificConfig: 'EZA=' },
  };
  assert.deepEqual(parseStreamInfo(info), info);
  assert.throws(() => parseStreamInfo({ ...info, schema: 2 }), StreamInfoError);
  assert.throws(() => parseStreamInfo({ ...info, stills: { perSecond: 0, width: 1, height: 1 } }), /perSecond/);
  assert.throws(() => parseStreamInfo({ ...info, audio: { ...info.audio, codec: 'opus' } }), /codec/);
  assert.throws(() => parseStreamInfo(null), StreamInfoError);
});

test('a young stream still gets a call, and a full window needs its minimum', () => {
  const stills = (n: number) => Array.from({ length: n }, (_, t) => ({ t }));
  assert.equal(framesForCall(stills(9), 8.7, 20, 10)!.length, 9, 'the window starts at the first still');
  assert.equal(framesForCall(stills(2), 8.7, 20, 10), null);
  const gappy = stills(100).filter((f) => f.t < 10 || f.t >= 40);
  assert.equal(framesForCall(gappy, 45, 20, 10), null, 'six frames of a window that should hold twenty');
  assert.equal(framesForCall(gappy, 60, 20, 10)!.length, 20);
});
