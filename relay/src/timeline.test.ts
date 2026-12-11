import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAacLcConfig } from './aac.ts';
import { createPipeClock, createVideoEnd, sessionStart, stillSeq } from './timeline.ts';

test('the first video frame of a pipe is the session start, and later frames count milliseconds from it', () => {
  const clock = createPipeClock(0);
  assert.equal(clock.video(21), 0);
  assert.equal(clock.video(1054), 1.033);
  assert.equal(clock.video(21 + 20_000), 20);
});

test('two pipes whose muxers shifted timestamps differently agree on the same frame', () => {
  const flv = createPipeClock(61.093333);
  const stills = createPipeClock(61.093333);
  assert.equal(flv.video(67), stills.video(21));
  assert.equal(flv.video(1067), stills.video(1021));
  assert.equal(flv.video(1067), 62.093);
});

test('audio before the first video frame has no place on the asset', () => {
  const clock = createPipeClock(10);
  assert.equal(clock.audio(0), undefined);
  clock.video(67);
  assert.equal(clock.audio(46), undefined);
  assert.equal(clock.audio(88), 10.021);
});

test('a session starts where this relay\'s video ended, or at the asset duration when the relay has no count', () => {
  assert.equal(sessionStart({ activeAssetDuration: 122.033 }, 120), 120, 'the relay\'s count beats Mux\'s ingest-clock duration');
  assert.equal(sessionStart({ activeAssetDuration: 122.033 }, undefined), 122.033, 'a restarted relay has only the backend');
  assert.equal(sessionStart({ activeAssetDuration: null }, 120), 0, 'no active asset means Mux starts a new one');
  assert.equal(sessionStart(undefined, 120), 120, 'no backend');
  assert.equal(sessionStart(undefined, undefined), 0);
});

test('a session\'s video ends one frame after its last frame, whatever order the frames arrived in', () => {
  const end = createVideoEnd();
  assert.equal(end.seconds(), undefined);
  // 30 fps with B-frames, in decode order: each P frame arrives before the B frames it precedes.
  for (const t of [119.8, 119.9, 119.833, 119.867, 119.967, 119.933]) end.add(t);
  assert.equal(end.seconds(), 120);
});

test('a still sequence number follows its time', () => {
  assert.equal(stillSeq(1835.021, 1), 1835);
  assert.equal(stillSeq(60.5, 1), 61);
  assert.equal(stillSeq(10.25, 4), 41);
});

test('AAC-LC configs are read and other profiles refused', () => {
  assert.deepEqual(readAacLcConfig(Uint8Array.from(Buffer.from('EZA=', 'base64'))), { sampleRate: 48000, channels: 2 });
  assert.deepEqual(readAacLcConfig(new Uint8Array([0x12, 0x08])), { sampleRate: 44100, channels: 1 });
  assert.throws(() => readAacLcConfig(new Uint8Array([0x2b, 0x92])), /not AAC-LC/);
});
