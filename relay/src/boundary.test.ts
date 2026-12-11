import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseRelayArgs } from './args.ts';
import { muxIngestUrl, parseGame, parseIngest, readIngestFile } from './backend.ts';
import { ffmpegArgs, redact } from './ffmpeg.ts';

test('with no ingest file the relay reads both the ingest and the game from the backend on 4100', () => {
  const options = parseRelayArgs(['--game', 'chain-1']);
  assert.deepEqual(options, {
    gameId: 'chain-1',
    port: 1935,
    ingest: { from: 'backend', url: 'http://localhost:4100' },
    backendUrl: 'http://localhost:4100',
    stillsPerSecond: 1,
  });
});

test('an ingest file alone means no backend, and with --backend the game still comes from it', () => {
  const alone = parseRelayArgs(['--game', 'test-relay', '--port', '1936', '--ingest-file', '.secrets/test-relay.json']);
  assert.deepEqual(alone.ingest, { from: 'file', path: '.secrets/test-relay.json' });
  assert.equal(alone.backendUrl, undefined);
  const stubbed = parseRelayArgs(['--game', 'test-relay', '--ingest-file', 'x.json', '--backend', 'http://127.0.0.1:5000']);
  assert.deepEqual(stubbed.ingest, { from: 'file', path: 'x.json' });
  assert.equal(stubbed.backendUrl, 'http://127.0.0.1:5000');
});

test('bad arguments are refused', () => {
  assert.throws(() => parseRelayArgs([]), /--game/);
  assert.throws(() => parseRelayArgs(['--game', 'Bad Game']), /--game/);
  assert.throws(() => parseRelayArgs(['--game', 'g', '--port', '0']), /--port/);
  assert.throws(() => parseRelayArgs(['--game', 'g', '--stills-per-second', '0']), /--stills-per-second/);
  assert.throws(() => parseRelayArgs(['--game', 'g', '--backend', 'localhost:4100']), /--backend/);
});

const game = {
  gameId: 'chain-1',
  home: 'Home',
  away: 'Away',
  players: ['A'],
  liveStreamId: 'ls',
  status: 'active',
  activeAssetId: 'asset',
  activeAssetDuration: 61.5,
  dvrPlaybackId: 'pb',
  startedAt: '2026-12-07T23:47:38.067Z',
};

test('a game from the backend is parsed, and a malformed one refused', () => {
  assert.deepEqual(parseGame(game), game);
  assert.equal(parseGame({ ...game, activeAssetDuration: null, activeAssetId: null }).activeAssetDuration, null);
  assert.throws(() => parseGame({ ...game, activeAssetDuration: '61.5' }), /activeAssetDuration/);
  assert.throws(() => parseGame({ ...game, status: 'live' }), /status/);
  assert.throws(() => parseGame([]), /not an object/);
});

test('the ingest file the test-stream script writes is read, and the Mux URL ends in the key', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'relay-')), 'game.json');
  const saved = { liveStreamId: 'ls', rtmpUrl: 'rtmps://global-live.mux.com:443/app', streamKey: 'k-1', playbackId: 'pb' };
  writeFileSync(path, JSON.stringify(saved));
  const ingest = await readIngestFile(path);
  assert.deepEqual(ingest, { rtmpUrl: saved.rtmpUrl, streamKey: 'k-1' });
  assert.equal(muxIngestUrl({ rtmpUrl: 'rtmps://host/app/', streamKey: 'k' }), 'rtmps://host/app/k');
  assert.throws(() => parseIngest({ rtmpUrl: 'https://host/app', streamKey: 'k' }), /rtmpUrl/);
  assert.throws(() => parseIngest({ rtmpUrl: 'rtmp://host/app', streamKey: '' }), /streamKey/);
});

test('a malformed ingest file is refused without quoting the key', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'relay-')), 'game.json');
  writeFileSync(path, '{"rtmpUrl": "rtmps://global-live.mux.com:443/app", "streamKey": SECRET-KEY}');
  await assert.rejects(readIngestFile(path), (error: Error) => /not valid JSON/.test(error.message) && !error.message.includes('SECRET'));
});

test('the stream key goes only into the Mux output, and never into a log line', () => {
  const args = ffmpegArgs({
    listenUrl: 'rtmp://0.0.0.0:1936/live/test-relay',
    muxUrl: 'rtmps://global-live.mux.com:443/app/the-key',
    stills: { perSecond: 1, width: 640, height: 360 },
  });
  assert.deepEqual(args.filter((arg) => arg.includes('the-key')), ['rtmps://global-live.mux.com:443/app/the-key']);
  assert.equal(args[args.indexOf('-loglevel') + 1], 'warning');
  assert.equal(
    redact('Error opening output rtmps://global-live.mux.com:443/app/the-key: the-key refused', ['the-key']),
    'Error opening output rtmps://global-live.mux.com:443/app/[redacted]: [redacted] refused',
  );
});
