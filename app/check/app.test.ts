import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPlaylistReady, parseAppToken, parseGame } from '../src/backend.ts';
import {
  advanceHighWater,
  newerDocument,
  parseMomentsDocument,
  revealedMoments,
  toPlayerKeyMoment,
} from '../src/moments.ts';
import { mergeTimes, timelineWindow } from '../src/playerTimes.ts';

const moment = (over: Record<string, unknown> = {}) => ({
  id: 'test-app-30.0',
  type: 'three_pointer',
  importance: 4,
  title: 'Corner Three',
  summary: 'Corner three puts the home team ahead',
  startTime: 30,
  endTime: 40,
  source: 'robots',
  detected: { start: 31, end: 38 },
  ...over,
});
const doc = (moments: unknown[] = [moment()], updatedAt = '2026-12-08T01:02:03.000Z') => ({
  schema: 1,
  gameId: 'test-app',
  updatedAt,
  moments,
});

test('a MomentsDocument parses and keeps its moments', () => {
  const parsed = parseMomentsDocument(doc());
  assert.equal(parsed.moments.length, 1);
  assert.equal(parsed.moments[0].endTime, 40);
});

test('a MomentsDocument with a bad field is refused with the field named', () => {
  assert.throws(() => parseMomentsDocument(doc([moment({ endTime: 'late' })])), /moments\[0\]\.endTime/);
  assert.throws(() => parseMomentsDocument(doc([moment({ importance: 9 })])), /importance/);
  assert.throws(() => parseMomentsDocument(doc([moment({ startTime: 50, endTime: 40 })])), /endTime/);
  assert.throws(() => parseMomentsDocument(doc([moment({ source: 'guess' })])), /source/);
  assert.throws(() => parseMomentsDocument({ ...doc(), schema: 2 }), /schema/);
  assert.throws(() => parseMomentsDocument('[]'), /expected an object/);
  assert.throws(() => parseMomentsDocument({ ...doc(), moments: {} }), /moments/);
});

test('an older document never replaces a newer one', () => {
  const newer = parseMomentsDocument(doc([moment()], '2026-12-08T01:02:03.000Z'));
  const older = parseMomentsDocument(doc([], '2026-12-08T01:00:00.000Z'));
  assert.equal(newerDocument(newer, older), newer);
  assert.equal(newerDocument(older, newer), newer);
  assert.equal(newerDocument(null, older), older);
});

test('a moment is revealed once the high-water mark reaches its endTime', () => {
  const moments = parseMomentsDocument(doc()).moments;
  assert.equal(revealedMoments(moments, 35).length, 0);
  assert.equal(revealedMoments(moments, 39.99).length, 0);
  assert.equal(revealedMoments(moments, 40).length, 1);
  assert.equal(revealedMoments(moments, 41).length, 1);
});

test('a seek back keeps the high-water mark, so a revealed moment stays', () => {
  const moments = parseMomentsDocument(doc()).moments;
  let highWater = 0;
  for (const currentTime of [35, 41, 20]) highWater = advanceHighWater(highWater, currentTime);
  assert.equal(highWater, 41);
  assert.equal(revealedMoments(moments, highWater).length, 1);
});

test('the high-water mark ignores times that are not numbers', () => {
  assert.equal(advanceHighWater(10, Number.NaN), 10);
  assert.equal(advanceHighWater(10, Number.POSITIVE_INFINITY), 10);
});

test('revealed moments come back ordered by startTime', () => {
  const moments = parseMomentsDocument(doc([moment({ id: 'b', startTime: 60, endTime: 70 }), moment({ id: 'a' })])).moments;
  assert.deepEqual(revealedMoments(moments, 100).map((m) => m.id), ['a', 'b']);
});

test('a moment maps to the player key moment', () => {
  assert.deepEqual(toPlayerKeyMoment(parseMomentsDocument(doc()).moments[0]), {
    startTime: 30,
    endTime: 40,
    title: 'Corner Three',
    description: 'Corner three puts the home team ahead',
    score: 0.8,
  });
});

test('the player timeline maps the seekable window on live and 0..duration otherwise', () => {
  assert.deepEqual(timelineWindow({ duration: 0, isLive: true, seekableStart: 100, seekableEnd: 400 }), { start: 100, end: 400 });
  assert.deepEqual(timelineWindow({ duration: 90, isLive: false }), { start: 0, end: 90 });
  assert.deepEqual(timelineWindow({ duration: 90, isLive: true }), { start: 0, end: 90 });
  assert.deepEqual(timelineWindow({ duration: Number.NaN }), { start: 0, end: 0 });
});

test('a game response keeps the active asset playback ID and drops the rest', () => {
  const game = parseGame({ gameId: 'test-app', dvrPlaybackId: 'abc', activeAssetId: 'asset1', liveStreamId: 'x' });
  assert.deepEqual(game, { gameId: 'test-app', dvrPlaybackId: 'abc', activeAssetId: 'asset1' });
  assert.equal(parseGame({ gameId: 'g', dvrPlaybackId: null }).dvrPlaybackId, null);
  assert.throws(() => parseGame({ gameId: 'g', dvrPlaybackId: 7 }), /dvrPlaybackId/);
  assert.throws(() => parseGame(null), /not an object/);
});

test('a token response needs a token and an expiry', () => {
  assert.deepEqual(parseAppToken({ token: 't', expiresAt: '2026-12-08T00:00:00.000Z' }).token, 't');
  assert.throws(() => parseAppToken({ expiresAt: 'x' }), /no token/);
  assert.throws(() => parseAppToken({ token: 't' }), /expiresAt/);
});

const answering = (status: number) => (async () => new Response('', { status })) as typeof fetch;

test('a playlist that answers 404 is not ready', async () => {
  assert.equal(await isPlaylistReady('abc', answering(404)), false);
});

test('a playlist request that throws is not ready', async () => {
  const failing = (async () => {
    throw new TypeError('Network request failed');
  }) as typeof fetch;
  assert.equal(await isPlaylistReady('abc', failing), false);
});

test('a playlist that answers 200 is ready', async () => {
  assert.equal(await isPlaylistReady('abc', answering(200)), true);
});

test('readiness requests the stream.mux.com playlist for the playback ID', async () => {
  const urls: string[] = [];
  const spy = (async (input: unknown) => {
    urls.push(String(input));
    return new Response('');
  }) as typeof fetch;
  await isPlaylistReady('abc', spy);
  assert.deepEqual(urls, ['https://stream.mux.com/abc.m3u8']);
});

test('a time update that carries the live fields moves the timeline window', () => {
  const before = { currentTime: 10, duration: 600, isLive: true, seekableStart: 0, seekableEnd: 589 };
  const after = mergeTimes(before, { currentTime: 604, duration: 604, isLive: true, seekableStart: 15, seekableEnd: 604 });
  assert.deepEqual(timelineWindow(after), { start: 15, end: 604 });
  assert.equal(after.currentTime, 604);
});

test('a time update without the live fields keeps the last known window', () => {
  const before = { currentTime: 10, duration: 600, isLive: true, seekableStart: 5, seekableEnd: 589 };
  const after = mergeTimes(before, { currentTime: 11, duration: 601 });
  assert.equal(after.isLive, true);
  assert.deepEqual(timelineWindow(after), { start: 5, end: 589 });
  assert.equal(after.duration, 601);
});
