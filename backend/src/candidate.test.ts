import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DetectorCandidate } from '../../shared/messages.ts';
import {
  ParseError, brandTerms, candidateIdFor, clipWindow, findKeyMomentsParameters, mediaIsReady, momentFromDetector,
  momentFromRobots, overlapSeconds, parseDetectorCandidate, parseRobotsMoment, rejectionReason,
} from './candidate.ts';

const candidate: DetectorCandidate = {
  moment: true, type: 'three_pointer', start: 20, end: 32, importance: 4, summary: 'Corner three', scoreboard: null, evidence: 'score changed',
};

test('a detector candidate parses and keeps its fields', () => {
  assert.deepEqual(parseDetectorCandidate(JSON.parse(JSON.stringify(candidate))), candidate);
});

test('a malformed candidate is refused with a reason', () => {
  const bad = (patch: object) => () => parseDetectorCandidate({ ...candidate, ...patch });
  assert.throws(bad({ moment: false }), ParseError);
  assert.throws(bad({ type: 'layup' }), /unknown type/);
  assert.throws(bad({ end: 20 }), /after start/);
  assert.throws(bad({ start: -1 }), /non-negative/);
  assert.throws(bad({ importance: 6 }), /importance/);
  assert.throws(bad({ start: 0, end: 500 }), /longer than/);
  assert.throws(bad({ scoreboard: { home: 1 } }), /scoreboard/);
  assert.throws(() => parseDetectorCandidate('x'), ParseError);
});

test('importance below 3 is rejected and 3 passes', () => {
  assert.match(rejectionReason({ ...candidate, importance: 2 }, [])!, /below 3/);
  assert.equal(rejectionReason({ ...candidate, importance: 3 }, []), null);
});

test('the overlap rule rejects only more than half of the candidate range', () => {
  assert.equal(overlapSeconds({ start: 0, end: 10 }, { start: 8, end: 20 }), 2);
  assert.equal(rejectionReason(candidate, [{ start: 26, end: 40 }]), null, '6 of 12 seconds is exactly half');
  assert.match(rejectionReason(candidate, [{ start: 25, end: 40 }])!, /overlaps/, '7 of 12 seconds is more than half');
  assert.equal(rejectionReason(candidate, [{ start: 40, end: 50 }]), null);
});

test('the clip is padded 5 s each side and never starts before 0', () => {
  assert.deepEqual(clipWindow({ start: 20, end: 32 }), { startTime: 15, endTime: 37 });
  assert.deepEqual(clipWindow({ start: 2, end: 10 }), { startTime: 0, endTime: 15 });
});

test('the clip waits until the asset holds end plus 8 s, so end plus 5 is inside media Mux reports slightly ahead', () => {
  assert.equal(mediaIsReady(null, candidate), false);
  assert.equal(mediaIsReady(37.9, candidate), false);
  assert.equal(mediaIsReady(39.9, candidate), false);
  assert.equal(mediaIsReady(40, candidate), true);
  const measuredLead = 2.033;
  assert.equal(mediaIsReady(40, candidate) && 40 - measuredLead >= clipWindow(candidate).endTime, true, 'the clip end survives a 2 s overstatement');
});

test('Robots times are added to the clip start', () => {
  const robots = { title: 'Corner Three Flips the Lead', startTime: 2.091, endTime: 14.091 };
  const moment = momentFromRobots('g', candidateIdFor(20), candidate, 15, robots);
  assert.equal(moment.startTime, 17.091);
  assert.equal(moment.endTime, 29.091);
  assert.equal(moment.title, robots.title);
  assert.equal(moment.source, 'robots');
  assert.equal(moment.id, 'g-20.0');
  assert.deepEqual(moment.detected, { start: 20, end: 32 });
  assert.equal(moment.type, 'three_pointer');
});

test('with no Robots moment the detector range and summary are used', () => {
  const moment = momentFromDetector('g', candidateIdFor(20), candidate);
  assert.deepEqual([moment.startTime, moment.endTime, moment.title, moment.source], [20, 32, 'Corner three', 'detector']);
});

test('a Robots output is used only when it is a well-formed moment inside the clip', () => {
  const output = (m: object) => ({ moments: [{ title: 'T', start_time: 1, end_time: 9, ...m }] });
  assert.deepEqual(parseRobotsMoment(output({}), 22), { title: 'T', startTime: 1, endTime: 9 });
  assert.equal(parseRobotsMoment({ moments: [] }, 22), null);
  assert.equal(parseRobotsMoment(null, 22), null);
  assert.equal(parseRobotsMoment(output({ title: ' ' }), 22), null);
  assert.equal(parseRobotsMoment(output({ end_time: 0.5 }), 22), null);
  assert.equal(parseRobotsMoment(output({ end_time: 40 }), 22), null);
});

test('brand terms hold the teams and at most 8 players within Mux limits', () => {
  const players = Array.from({ length: 12 }, (_, i) => `Player ${i}`);
  const terms = brandTerms('Home', 'Away', players);
  assert.equal(terms.length, 10);
  assert.deepEqual(terms, ['Home', 'Away', ...players.slice(0, 8)]);
  assert.equal(terms.includes('Player 8'), false);
  assert.deepEqual(brandTerms('A'.repeat(41), 'Away', []), ['Away']);
  assert.ok(brandTerms('H', 'A', Array(8).fill('x'.repeat(39))).join('').length <= 240);
});

test('the find-key-moments parameters follow the detector prompt', () => {
  const p = findKeyMomentsParameters('clip1', ['Home']);
  assert.equal(p.asset_id, 'clip1');
  assert.equal(p.max_moments, 1);
  assert.equal(p.use_shots, true);
  assert.deepEqual(p.target_duration, { min: 6, max: 20 });
  assert.deepEqual(p.output_steering.brand_terms, ['Home']);
  assert.equal('brand_terms' in findKeyMomentsParameters('c', []).output_steering, false);
});
