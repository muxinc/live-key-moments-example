import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DetectorCandidate, MomentsDocument } from '../../shared/messages.ts';
import { GameEngine, GameEndedError } from './engine.ts';
import type { Asset, Job, LiveStream, Mux } from './mux.ts';
import { createMemoryStore, type GameState } from './store.ts';

const candidate = (patch: Partial<DetectorCandidate> = {}): DetectorCandidate => ({
  moment: true, type: 'dunk', start: 20, end: 32, importance: 4, summary: 'Big dunk', scoreboard: null, evidence: 'e', ...patch,
});

function fakeMux() {
  const calls: string[] = [];
  const assets = new Map<string, Asset>();
  const jobs = new Map<string, Job>();
  let stream: LiveStream = { id: 's1', status: 'active', streamKey: 'k', activeAssetId: 'live', passthrough: null };
  let failing = false;
  assets.set('live', { id: 'live', status: 'ready', duration: 10, passthrough: null, publicPlaybackId: 'p', startedAt: null, sourceAssetId: null });
  const mux: Mux = {
    createLiveStream: async () => stream,
    getLiveStream: async () => {
      if (failing) throw new Error('Mux 503');
      return stream;
    },
    completeLiveStream: async () => void calls.push('complete'),
    getAsset: async (id) => assets.get(id) ?? null,
    createClip: async ({ candidateId, startTime, endTime }) => {
      calls.push(`clip ${startTime}-${endTime}`);
      const clip: Asset = { id: `clip-${candidateId}`, status: 'preparing', duration: null, passthrough: 'x', publicPlaybackId: null, startedAt: null, sourceAssetId: 'live' };
      assets.set(clip.id, clip);
      return clip;
    },
    findClip: async (_g, candidateId) => assets.get(`clip-${candidateId}`) ?? null,
    deleteAsset: async (id) => void (calls.push(`delete ${id}`), assets.delete(id)),
    createFindKeyMomentsJob: async ({ parameters }) => {
      calls.push(`job ${(parameters as { asset_id: string }).asset_id}`);
      const job: Job = { id: `job-${jobs.size}`, status: 'pending', outputs: null, assetId: (parameters as { asset_id: string }).asset_id };
      jobs.set(job.id, job);
      return job;
    },
    getJob: async (id) => jobs.get(id)!,
    findJobForAsset: async (assetId) => [...jobs.values()].find((j) => j.assetId === assetId) ?? null,
  };
  return {
    mux, calls, assets, jobs,
    setDuration: (d: number) => (assets.get('live')!.duration = d),
    readyClip: (id: string) => (assets.get(id)!.status = 'ready'),
    setFailing: (value: boolean) => (failing = value),
    setStream: (patch: Partial<LiveStream>) => (stream = { ...stream, ...patch }),
  };
}

function setup() {
  const fake = fakeMux();
  const store = createMemoryStore();
  const docs: MomentsDocument[] = [];
  const state: GameState = {
    game: { gameId: 'g', home: 'Home', away: 'Away', players: ['P One'], liveStreamId: 's1', createdAt: '' },
    candidates: {}, moments: [], ended: false,
  };
  let now = Date.parse('2026-12-07T00:00:00Z');
  const advance = (seconds: number) => (now += seconds * 1000);
  const make = (s: GameState = state) =>
    new GameEngine(s, { mux: fake.mux, store, sink: { publish: (d) => void docs.push(d) }, now: () => new Date(now) });
  return { fake, store, docs, state, engine: make(), make, advance };
}

test('a candidate walks waiting, clipping, robots_running and published, then its clip goes', async () => {
  const { fake, engine, docs } = setup();
  assert.deepEqual(engine.submit(candidate()), { candidateId: 'c20.0', state: 'waiting_for_media' });

  fake.setDuration(39.9);
  await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'waiting_for_media');
  assert.deepEqual(fake.calls, []);

  fake.setDuration(40);
  await engine.tick();
  assert.deepEqual(fake.calls, ['clip 15-37']);
  assert.equal(engine.state.candidates['c20.0']!.state, 'clipping');

  fake.readyClip('clip-c20.0');
  await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'robots_running');
  assert.deepEqual(fake.calls.slice(1), ['job clip-c20.0']);

  await engine.onJob('c20.0', {
    id: 'job-0',
    status: 'completed',
    assetId: 'clip-c20.0',
    outputs: { moments: [{ title: 'Throw It Down', start_time: 3, end_time: 15 }] },
  });

  const record = engine.state.candidates['c20.0']!;
  assert.equal(record.state, 'published');
  assert.equal(engine.state.moments[0]!.startTime, 18);
  assert.equal(engine.state.moments[0]!.endTime, 30);
  assert.equal(engine.state.moments[0]!.source, 'robots');
  assert.equal(fake.assets.has('clip-c20.0'), false);
  assert.equal(docs.at(-1)!.moments.length, 1);
  assert.equal(engine.isIdle, true);
});

test('a job that errors publishes the detector range', async () => {
  const { fake, engine } = setup();
  engine.submit(candidate());
  fake.setDuration(60);
  await engine.tick();
  fake.readyClip('clip-c20.0');
  await engine.tick();
  await engine.onJob('c20.0', { id: 'job-0', status: 'errored', assetId: 'clip-c20.0', outputs: null });
  assert.equal(engine.state.candidates['c20.0']!.state, 'published_fallback');
  assert.deepEqual(engine.state.moments.map((m) => [m.source, m.startTime, m.title]), [['detector', 20, 'Big dunk']]);
  assert.equal(fake.assets.has('clip-c20.0'), false);
});

test('a job whose webhook never comes is polled after a minute', async () => {
  const { fake, engine, advance } = setup();
  engine.submit(candidate());
  fake.setDuration(60);
  await engine.tick();
  fake.readyClip('clip-c20.0');
  await engine.tick();
  fake.jobs.get('job-0')!.status = 'completed';
  fake.jobs.get('job-0')!.outputs = { moments: [{ title: 'Throw It Down', start_time: 3, end_time: 15 }] };
  advance(59);
  await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'robots_running', 'the webhook still has time to arrive');
  advance(1);
  await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'published');
  assert.equal(engine.state.moments[0]!.source, 'robots');
});

test('a job restored without a start time is polled at once', async () => {
  const { fake, engine, store, make } = setup();
  engine.submit(candidate());
  fake.setDuration(60);
  await engine.tick();
  fake.readyClip('clip-c20.0');
  await engine.tick();
  fake.jobs.get('job-0')!.status = 'errored';
  const restored = store.load('g')!;
  delete restored.candidates['c20.0']!.job!.startedAt;
  await make(restored).tick();
  assert.equal(restored.candidates['c20.0']!.state, 'published_fallback');
});

test('a webhook completion settles the job without polling', async () => {
  const { fake, engine } = setup();
  engine.submit(candidate());
  fake.setDuration(60);
  await engine.tick();
  fake.readyClip('clip-c20.0');
  await engine.tick();
  await engine.onJob('c20.0', { id: 'job-0', status: 'completed', assetId: null, outputs: { moments: [] } });
  assert.equal(engine.state.candidates['c20.0']!.state, 'published_fallback');
  await engine.onJob('c20.0', { id: 'other', status: 'completed', assetId: null, outputs: { moments: [] } });
  assert.equal(engine.state.moments.length, 1);
});

test('a low importance or overlapping candidate is rejected and creates nothing', async () => {
  const { fake, engine } = setup();
  assert.equal(engine.submit(candidate({ importance: 2 })).state, 'rejected');
  assert.equal(engine.submit(candidate({ start: 20.5, end: 30 })).state, 'waiting_for_media');
  assert.equal(engine.submit(candidate({ start: 21, end: 31 })).state, 'rejected', 'overlaps an in-flight candidate');
  assert.equal(engine.submit(candidate({ start: 20.5, end: 30 })).state, 'waiting_for_media', 'the same candidate twice is one candidate');
  fake.setDuration(5);
  await engine.tick();
  assert.deepEqual(fake.calls, []);
});

test('a restart keeps the moments and does not run a second job for one candidate', async () => {
  const { fake, engine, store, make } = setup();
  engine.submit(candidate());
  fake.setDuration(60);
  await engine.tick();
  fake.readyClip('clip-c20.0');
  await engine.tick();
  assert.equal(fake.jobs.size, 1);

  const restarted = make(store.load('g')!);
  await restarted.tick();
  await restarted.tick();
  assert.equal(fake.jobs.size, 1);
  assert.equal(restarted.state.candidates['c20.0']!.state, 'robots_running');

  const crashed = store.load('g')!;
  crashed.candidates['c20.0']!.state = 'clipping';
  crashed.candidates['c20.0']!.job = undefined;
  await make(crashed).tick();
  assert.equal(fake.jobs.size, 1, 'a job whose id was lost is found by its clip, not created again');
  assert.equal(crashed.candidates['c20.0']!.state, 'robots_running');
});

test('a crash after the clip request adopts the clip instead of cutting another', async () => {
  const { fake, store, make, engine } = setup();
  engine.submit(candidate());
  const crashed = store.load('g')!;
  crashed.candidates['c20.0']!.clip = { assetId: null, startTime: 15, endTime: 37, deleted: false };
  fake.assets.set('clip-c20.0', { id: 'clip-c20.0', status: 'preparing', duration: null, passthrough: 'x', publicPlaybackId: null, startedAt: null, sourceAssetId: 'live' });
  fake.setDuration(60);
  await make(crashed).tick();
  assert.deepEqual(fake.calls, []);
  assert.equal(crashed.candidates['c20.0']!.clip!.assetId, 'clip-c20.0');
});

test('ending the game completes the stream, deletes every clip and publishes fallbacks', async () => {
  const { fake, engine } = setup();
  engine.submit(candidate());
  fake.setDuration(60);
  await engine.tick();
  assert.equal(fake.assets.has('clip-c20.0'), true);
  await engine.end();
  assert.equal(fake.assets.has('clip-c20.0'), false);
  assert.ok(fake.calls.includes('complete'));
  assert.equal(engine.state.candidates['c20.0']!.state, 'published_fallback');
  assert.throws(() => engine.submit(candidate({ start: 90, end: 100 })), GameEndedError);
});

test('moments come out ordered by start time', async () => {
  const { fake, engine, advance } = setup();
  engine.submit(candidate({ start: 100, end: 110 }));
  engine.submit(candidate({ start: 20, end: 30 }));
  fake.setDuration(300);
  await engine.tick();
  fake.readyClip('clip-c100.0');
  fake.readyClip('clip-c20.0');
  await engine.tick();
  for (const job of fake.jobs.values()) job.status = 'errored';
  advance(60);
  await engine.tick();
  assert.deepEqual(engine.document().moments.map((m) => m.startTime), [20, 100]);
});

test('a candidate that waits too long for media falls back', async () => {
  const fake = fakeMux();
  const store = createMemoryStore();
  let now = Date.parse('2026-12-07T00:00:00Z');
  const state: GameState = { game: { gameId: 'g', home: 'H', away: 'A', players: [], liveStreamId: 's1', createdAt: '' }, candidates: {}, moments: [], ended: false };
  const engine = new GameEngine(state, { mux: fake.mux, store, sink: { publish() {} }, now: () => new Date(now) });
  engine.submit(candidate());
  now += 301_000;
  await engine.tick();
  assert.equal(state.candidates['c20.0']!.state, 'published_fallback');
});

test('a run of Mux errors that ends does not move candidates to fallback, and the budget resets on success', async () => {
  const { fake, engine } = setup();
  engine.submit(candidate());
  fake.setDuration(60);
  fake.setFailing(true);
  for (let i = 0; i < 25; i++) await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'waiting_for_media', 'a failing shared lookup is not charged to the candidate');
  assert.equal(engine.state.candidates['c20.0']!.attempts, 0);
  fake.setFailing(false);
  await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'clipping');
});

test('per-candidate failures reset after a success and only a long run gives up', async () => {
  const { fake, engine } = setup();
  engine.submit(candidate());
  fake.setDuration(60);
  await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'clipping');
  const getAsset = fake.mux.getAsset;
  let broken = true;
  fake.mux.getAsset = async (id) => {
    if (broken) throw new Error('Mux 503');
    return getAsset(id);
  };
  for (let i = 0; i < 9; i++) await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'clipping');
  assert.equal(engine.state.candidates['c20.0']!.attempts, 9);
  broken = false;
  await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.attempts, 0);
  broken = true;
  for (let i = 0; i < 10; i++) await engine.tick();
  assert.equal(engine.state.candidates['c20.0']!.state, 'published_fallback');
});

test('a clip left by an older recording of the game is not adopted', async () => {
  const { fake, store, make, engine } = setup();
  engine.submit(candidate());
  const crashed = store.load('g')!;
  crashed.candidates['c20.0']!.clip = { assetId: null, startTime: 15, endTime: 37, deleted: false };
  fake.assets.set('clip-c20.0', { id: 'clip-c20.0', status: 'ready', duration: 22, passthrough: 'x', publicPlaybackId: null, startedAt: null, sourceAssetId: 'an-older-recording' });
  fake.setDuration(60);
  await make(crashed).tick();
  assert.deepEqual(fake.calls, ['clip 15-37'], 'a new clip is cut from the active asset');
});

test('ending the game deletes a clip whose id was never saved', async () => {
  const { fake, store, make, engine } = setup();
  engine.submit(candidate());
  const crashed = store.load('g')!;
  crashed.candidates['c20.0']!.clip = { assetId: null, startTime: 15, endTime: 37, deleted: false };
  fake.assets.set('clip-c20.0', { id: 'clip-c20.0', status: 'ready', duration: 22, passthrough: 'x', publicPlaybackId: null, startedAt: null, sourceAssetId: 'live' });
  await make(crashed).end();
  assert.equal(fake.assets.has('clip-c20.0'), false);
});
