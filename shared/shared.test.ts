import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeStill, encodeStill } from './stills.ts';
import { GAME_ID_PATTERN, clipPassthrough, gamePassthrough, isGame, isOurs } from './config.ts';

test('a still round-trips its header and JPEG bytes', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const header = { t: 1835.0, seq: 1835, width: 640, height: 360 };
  const decoded = decodeStill(encodeStill(header, jpeg));
  assert.deepEqual(decoded.header, header);
  assert.deepEqual([...decoded.jpeg], [...jpeg]);
});

test('a still decodes from a view into a larger buffer', () => {
  const encoded = encodeStill({ t: 1, seq: 1, width: 2, height: 2 }, new Uint8Array([9]));
  const padded = new Uint8Array(encoded.length + 8);
  padded.set(encoded, 8);
  assert.deepEqual([...decodeStill(padded.subarray(8)).jpeg], [9]);
});

test('a truncated still is refused', () => {
  const encoded = encodeStill({ t: 1, seq: 1, width: 2, height: 2 }, new Uint8Array([9]));
  assert.throws(() => decodeStill(encoded.subarray(0, 10)), /exceeds payload/);
});

test('passthrough helpers match only this project and the named game', () => {
  assert.equal(gamePassthrough('chain-1'), 'live-key-moments game=chain-1');
  assert.ok(isGame(clipPassthrough('chain-1', 'c7'), 'chain-1'));
  assert.ok(!isGame(gamePassthrough('chain-10'), 'chain-1'));
  assert.ok(!isOurs('another-project game=chain-1'));
  assert.ok(!isOurs(null));
});

test('game ids are lowercase slugs', () => {
  assert.ok(GAME_ID_PATTERN.test('test-relay'));
  assert.ok(!GAME_ID_PATTERN.test('Test Relay'));
  assert.ok(!GAME_ID_PATTERN.test('../x'));
});
