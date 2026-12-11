// Subscribe to a game's feed for a while and check it against the relay's pass rules.
//   scripts/keychain-env.sh node relay/check/feed-check.ts --game test-relay --seconds 60 [--save DIR]
// With --save, every still is written to DIR/still-<t>.jpg for relay/check/clock-check.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { locTimestampUs } from '@caprid/moq-media';
import { type MoqtObject, connectSupervisedSubscriber, readJSON } from '@caprid/relay/node';
import { mintCapridToken } from '../../shared/caprid-token.ts';
import { GAME_ID_PATTERN, config, feedPath, toNamespace } from '../../shared/config.ts';
import type { StillHeader, StreamInfo } from '../../shared/messages.ts';
import { decodeStill } from '../../shared/stills.ts';

const { values } = parseArgs({ options: { game: { type: 'string' }, seconds: { type: 'string', default: '60' }, save: { type: 'string' } } });
const gameId = values.game ?? '';
const seconds = Number(values.seconds);
if (!GAME_ID_PATTERN.test(gameId) || !(seconds > 5)) {
  console.error('usage: scripts/keychain-env.sh node relay/check/feed-check.ts --game GAME_ID --seconds 60 [--save DIR]');
  process.exit(2);
}
if (values.save) mkdirSync(values.save, { recursive: true });

const path = feedPath(gameId);
const namespace = toNamespace(path);
const { tracks } = config.caprid;
const subscriber = await connectSupervisedSubscriber({
  getToken: async () => (await mintCapridToken({ subscribe: [path] }, 600)).token,
});

let info: StreamInfo | undefined;
const stills: StillHeader[] = [];
let notIncreasing = 0;
const audioUs: number[] = [];
let audioTrackProperties: MoqtObject['properties'] = [];
const errors: string[] = [];
const onError = (track: string) => (error: unknown) => errors.push(`${track}: ${String(error)}`);
const normal = (object: MoqtObject) => object.status === 'normal';

subscriber.want('stream', { namespace, track: tracks.stream, generations: true }, {
  onObject: (object) => {
    if (!normal(object)) return;
    try {
      info = parseStreamInfo(readJSON(object));
    } catch (error) {
      errors.push(String(error));
    }
  },
  onError: onError(tracks.stream),
});
subscriber.want('stills', { namespace, track: tracks.stills, generations: true }, {
  onObject: (object) => {
    if (!normal(object)) return;
    const { header, jpeg } = decodeStill(object.payload);
    const last = stills.at(-1);
    if (last && header.t <= last.t) notIncreasing++;
    stills.push(header);
    if (values.save) writeFileSync(join(values.save, `still-${header.t.toFixed(3)}.jpg`), jpeg);
  },
  onError: onError(tracks.stills),
});
subscriber.want('audio', { namespace, track: tracks.audio, generations: true }, {
  onSubscribed: (subscribed) => {
    audioTrackProperties = subscribed.trackProperties;
  },
  onObject: (object) => {
    const us = normal(object) ? locTimestampUs(object.properties, { trackProperties: audioTrackProperties }) : undefined;
    if (us !== undefined) audioUs.push(us);
  },
  onError: onError(tracks.audio),
});

console.log(`subscribed to ${path} for ${seconds} s`);
await sleep(seconds * 1000);
subscriber.close();

const audioT = info ? audioUs.map((us) => (us - info!.timeOriginUs) / 1e6) : [];
const frameSeconds = info ? 1024 / info.audio.sampleRate : 0;
const audioCoverage = audioUs.length * frameSeconds;
// LOC timestamps the relay set step by whole AAC frames, give or take the millisecond t is rounded to. Timestamps
// stamped on arrival, or taken from the wrong clock, would not.
const sortedAudioT = audioT.toSorted((a, b) => a - b);
const steps = sortedAudioT.slice(1).map((t, i) => t - sortedAudioT[i]);
const offClock = steps.filter((step) => {
  const frames = Math.round(step / frameSeconds);
  return frames < 1 || Math.abs(step - frames * frameSeconds) > 0.0015;
}).length;
const missingFrames = steps.reduce((sum, step) => sum + Math.max(0, Math.round(step / frameSeconds) - 1), 0);
const lastStill = stills.at(-1)?.t;
const lastAudio = audioT.at(-1);
const latencyMs = info && audioUs.length ? Date.now() - audioUs.at(-1)! / 1000 : undefined;
const minimum = seconds - 5;
const rules: [string, boolean][] = [
  [`at least ${minimum * (info?.stills.perSecond ?? 1)} stills: ${stills.length}`, stills.length >= minimum * (info?.stills.perSecond ?? 1)],
  [`still t strictly increasing: ${notIncreasing} stills not after the one before`, notIncreasing === 0],
  [`audio covers at least ${minimum} s: ${audioCoverage.toFixed(2)} s in ${audioUs.length} frames`, audioCoverage >= minimum],
  [`audio timestamps step by whole AAC frames: ${offClock} of ${steps.length} steps off, ${missingFrames} frames missing`, steps.length > 0 && offClock === 0],
  [`last still t ${lastStill} within 3 s of last audio t ${lastAudio}`, lastStill !== undefined && lastAudio !== undefined && Math.abs(lastStill - lastAudio) <= 3],
  [`StreamInfo arrived: ${JSON.stringify(info)}`, info !== undefined],
];
console.log(`stills t ${stills[0]?.t} .. ${lastStill}; audio t ${audioT[0]} .. ${lastAudio}; last audio ${latencyMs} ms behind the wall clock`);
for (const [rule, ok] of rules) console.log(`${ok ? 'PASS' : 'FAIL'} ${rule}`);
for (const error of errors) console.log(`error ${error}`);
process.exit(rules.every(([, ok]) => ok) ? 0 : 1);

function parseStreamInfo(value: unknown): StreamInfo {
  const doc = value as StreamInfo;
  const ok =
    doc?.schema === 1 &&
    doc.gameId === gameId &&
    Number.isSafeInteger(doc.timeOriginUs) &&
    typeof doc.relayStartedAt === 'string' &&
    doc.stills?.perSecond > 0 &&
    doc.audio?.codec === 'mp4a.40.2' &&
    doc.audio.sampleRate > 0 &&
    doc.audio.channels > 0 &&
    typeof doc.audio.audioSpecificConfig === 'string';
  if (!ok) throw new Error(`malformed StreamInfo: ${JSON.stringify(value)}`);
  return doc;
}
