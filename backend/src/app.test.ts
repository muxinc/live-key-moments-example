import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { App } from './app.ts';
import { stateDirFor } from './paths.ts';
import type { Asset, LiveStream, Mux } from './mux.ts';
import { createMemoryStore } from './store.ts';

const stream: LiveStream = { id: 's1', status: 'idle', streamKey: 'secret-key', activeAssetId: 'a1', passthrough: null };
const asset: Asset = { id: 'a1', status: 'ready', duration: 42.5, passthrough: null, publicPlaybackId: 'pb', startedAt: '2026-12-07T00:00:00Z', sourceAssetId: null };
let createCalls = 0;
const mux = {
  createLiveStream: async () => {
    createCalls++;
    await new Promise((r) => setTimeout(r, 30));
    return stream;
  },
  getLiveStream: async () => stream,
  getAsset: async () => asset,
  completeLiveStream: async () => {},
} as unknown as Mux;

let app: App;
let base: string;
let close: () => void;

before(async () => {
  app = new App({ mux, store: createMemoryStore(), openSink: () => ({ publish() {} }), mintToken: async (grants, seconds) => ({ token: JSON.stringify([grants, seconds]), expiresAt: 'x' }) });
  const server = app.server().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => close());

const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });

test('creating a game returns the Game with times from the active asset, and no secrets', async () => {
  const res = await post('/games', { gameId: 'g1', home: 'Home', away: 'Away', players: ['A'] });
  assert.equal(res.status, 201);
  const game = (await res.json()) as Record<string, unknown>;
  assert.equal(game.activeAssetDuration, 42.5);
  assert.equal(game.dvrPlaybackId, 'pb');
  assert.equal(game.startedAt, '2026-12-07T00:00:00Z');
  assert.equal(JSON.stringify(game).includes('secret-key'), false);
  assert.equal((await post('/games', { gameId: 'g1', home: 'Home', away: 'Away' })).status, 200);
});

test('a bad game id or body is a 400 and an unknown game is a 404', async () => {
  assert.equal((await post('/games', { gameId: '../x', home: 'a', away: 'b' })).status, 400);
  assert.equal((await fetch(`${base}/games/nope`)).status, 404);
  assert.equal((await post('/games/g1/candidates', { moment: true })).status, 400);
});

test('ingest is served to localhost', async () => {
  const res = await fetch(`${base}/games/g1/ingest`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { rtmpUrl: 'rtmps://global-live.mux.com:443/app', streamKey: 'secret-key' });
});

test('the token is subscribe-only on the moments path for 10 minutes', async () => {
  const body = (await (await fetch(`${base}/games/g1/token`)).json()) as { token: string };
  assert.deepEqual(JSON.parse(body.token), [{ subscribe: ['games/g1/moments'] }, 600]);
});

test('a candidate is accepted with 202 and listed state', async () => {
  const res = await post('/games/g1/candidates', {
    moment: true, type: 'dunk', start: 5, end: 12, importance: 1, summary: 's', scoreboard: null, evidence: 'e',
  });
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { candidateId: 'c5.0', state: 'rejected' });
});

test('webhooks for other projects and unknown games are ignored with a 200', async () => {
  const event = (passthrough: string) => ({ type: 'robots.v1.job.find_key_moments.completed', data: { id: 'j', status: 'completed', passthrough } });
  assert.equal((await post('/webhooks/mux', event('another-project game=g1 candidate=c5.0'))).status, 200);
  assert.equal((await post('/webhooks/mux', event('live-key-moments game=zzz candidate=c5.0'))).status, 200);
  assert.equal((await post('/webhooks/mux', event('live-key-moments game=g1 candidate=c99.0'))).status, 200);
});

test('two POST /games for one id at once create one live stream', async () => {
  const before = createCalls;
  const [a, b] = await Promise.all([post('/games', { gameId: 'dup', home: 'a', away: 'b' }), post('/games', { gameId: 'dup', home: 'a', away: 'b' })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(createCalls - before, 1);
});

test('restoring games never waits for Caprid', () => {
  const store = createMemoryStore();
  store.save({ game: { gameId: 'old', home: 'h', away: 'a', players: [], liveStreamId: 's1', createdAt: '' }, candidates: {}, moments: [], ended: false });
  const restored = new App({ mux, store, openSink: () => ({ publish() {} }) });
  restored.restore();
  assert.equal(restored.engines.has('old'), true);
});

test('each port keeps its own state directory unless one is given', () => {
  assert.match(stateDirFor(4110), /backend\/state\/4110\/$/);
  assert.notEqual(stateDirFor(4100), stateDirFor(4110));
  assert.equal(stateDirFor(4110, '/tmp/x'), '/tmp/x');
});
