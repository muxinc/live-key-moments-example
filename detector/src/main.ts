import { parseArgs } from 'node:util';
import { connectSupervisedSubscriber } from '@caprid/relay/node';
import { readJSON } from '@caprid/relay';
import { locTimestampUs } from '@caprid/moq-media';
import type { KeyValuePair } from '@caprid/moq-core';
import { config, feedPath, toNamespace } from '../../shared/config.ts';
import { mintCapridToken } from '../../shared/caprid-token.ts';
import type { DetectorCandidate, Game, MomentsDocument, StreamInfo } from '../../shared/messages.ts';
import { decodeStill } from '../../shared/stills.ts';
import { AudioLevels } from './audio.ts';
import { createAsker } from './model.ts';
import { buildUserContent, framesForCall, type Frame } from './prompt.ts';
import { ScoreWatcher, readScoreRegions } from './score.ts';
import { ReportedList } from './reported.ts';
import { postUntilAnswered } from './post.ts';
import { parseStreamInfo } from './streaminfo.ts';
import { createLoudnessTrigger, dueCall, windowEnd, type Pending } from './trigger.ts';

const WINDOW_SECONDS = 20;
const SETTLE_SECONDS = 2;
const CALL_COOLDOWN_SECONDS = 8;
const WINDOW_MARGIN_SECONDS = 3;
const STALE_TRIGGER_SECONDS = 30;
const KEEP_SECONDS = 60;

const { values } = parseArgs({
  options: {
    game: { type: 'string' },
    backend: { type: 'string', default: `http://localhost:${config.ports.backend}` },
    'dry-run': { type: 'boolean', default: false },
    home: { type: 'string' },
    away: { type: 'string' },
    players: { type: 'string' },
    'max-calls': { type: 'string' },
  },
});
if (!values.game) throw new Error('usage: main.ts --game GAME_ID [--backend URL] [--dry-run] [--home NAME --away NAME --players A,B]');
const gameId: string = values.game;
const dryRun = values['dry-run'];
const log = (message: string) => console.error(`${new Date().toISOString()} ${message}`);

async function loadNames(): Promise<{ home: string; away: string; players: string[] }> {
  if (dryRun) return { home: values.home ?? 'Home', away: values.away ?? 'Away', players: (values.players ?? '').split(',').map((p) => p.trim()).filter(Boolean) };
  const res = await fetch(`${values.backend}/games/${gameId}`);
  if (!res.ok) throw new Error(`GET /games/${gameId} returned ${res.status}`);
  const game = (await res.json()) as Game;
  return { home: game.home, away: game.away, players: game.players };
}

const reported = new ReportedList();
async function refreshReported(): Promise<void> {
  if (dryRun) return;
  try {
    const res = await fetch(`${values.backend}/games/${gameId}/moments`);
    if (res.ok) reported.sync(((await res.json()) as MomentsDocument).moments);
  } catch (err) {
    log(`could not read the backend's moments: ${String(err)}`);
  }
}

function deliver(candidate: DetectorCandidate): void {
  reported.post(candidate);
  if (dryRun) {
    console.log(JSON.stringify(candidate));
    return;
  }
  void postUntilAnswered(
    async () => {
      const res = await fetch(`${values.backend}/games/${gameId}/candidates`, { method: 'POST', body: JSON.stringify(candidate) });
      log(`posted candidate ${candidate.start}-${candidate.end}: ${res.status} ${await res.text()}`);
      return res.status;
    },
    undefined,
    (reason, delay) => log(`candidate ${candidate.start}-${candidate.end} not delivered (${reason}), retrying in ${delay} ms`),
  );
}

const names = await loadNames();
const ask = createAsker();
const trigger = createLoudnessTrigger();
const stills = new Map<number, Frame>();
let info: StreamInfo | undefined;
let levels: AudioLevels | undefined;
let audioConfig = '';
let pending: Pending | null = null;
let lastCallT = -Infinity;
let busy = false;
let calls = 0;
const maxCalls = values['max-calls'] === undefined ? Infinity : Number(values['max-calls']);
let latestStillT = -Infinity;
const seenAudio = new Set<number>();
let scoreboard: DetectorCandidate['scoreboard'] = null;
const scoreWatcher = new ScoreWatcher();
let totalIn = 0;
let totalOut = 0;

function onLoudness(sample: { t: number; rms: number }): void {
  const at = trigger.push(sample);
  if (at !== null) {
    log(`trigger: loud audio from t=${at.toFixed(1)} (rms ${sample.rms.toFixed(2)})`);
    pending ??= { triggeredAt: at };
  }
}

async function maybeCall(): Promise<void> {
  if (busy || calls >= maxCalls || !dueCall(pending, latestStillT, lastCallT, SETTLE_SECONDS, CALL_COOLDOWN_SECONDS)) return;
  const endT = windowEnd(latestStillT, pending!.triggeredAt, SETTLE_SECONDS, WINDOW_MARGIN_SECONDS);
  const minFrames = Math.max(3, Math.floor((info?.stills.perSecond ?? 1) * WINDOW_SECONDS * 0.5));
  const frames = framesForCall([...stills.values()], endT, WINDOW_SECONDS, minFrames);
  if (!frames) {
    if (latestStillT > pending!.triggeredAt + STALE_TRIGGER_SECONDS) {
      log(`dropped the trigger at t=${pending!.triggeredAt.toFixed(1)}: too few frames`);
      pending = null;
    }
    return;
  }
  busy = true;
  calls++;
  const triggeredAt = pending!.triggeredAt;
  pending = null;
  lastCallT = latestStillT;
  try {
    await refreshReported();
    const window = { first: frames[0]!.t, last: frames.at(-1)!.t };
    const { answer, usage } = await ask(buildUserContent({ game: names, scoreboard, reported: reported.list(), frames }), window);
    totalIn += usage.inputTokens;
    totalOut += usage.outputTokens;
    log(`usage: input_tokens=${usage.inputTokens} output_tokens=${usage.outputTokens} (total ${totalIn} in, ${totalOut} out over ${calls} calls)`);
    scoreboard = (answer.moment ? answer.candidate.scoreboard : answer.scoreboard) ?? scoreboard;
    if (answer.moment) {
      log(`model: moment ${answer.candidate.type} ${answer.candidate.start}-${answer.candidate.end} importance ${answer.candidate.importance}`);
      deliver(answer.candidate);
    } else {
      log(`model: no moment (trigger t=${triggeredAt.toFixed(1)}, ${frames.length} frames ${window.first}-${window.last})`);
    }
  } catch (err) {
    log(`model call failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    busy = false;
  }
}

let scoreChain: Promise<void> = Promise.resolve();
function watchScore(t: number, jpeg: Uint8Array): void {
  scoreChain = scoreChain
    .then(async () => {
      const changedAt = scoreWatcher.push(t, await readScoreRegions(jpeg));
      if (changedAt !== null) {
        log(`trigger: score digits changed at t=${changedAt.toFixed(1)}`);
        pending ??= { triggeredAt: changedAt };
        void maybeCall();
      }
    })
    .catch((err) => log(`score check failed: ${String(err)}`));
}

function onStill(payload: Uint8Array): void {
  if (payload.length === 0) return;
  const { header, jpeg } = decodeStill(payload);
  if (stills.has(header.seq)) return;
  stills.set(header.seq, { t: header.t, jpeg: Uint8Array.from(jpeg) });
  watchScore(header.t, stills.get(header.seq)!.jpeg);
  latestStillT = Math.max(latestStillT, header.t);
  for (const [seq, frame] of stills) if (frame.t < latestStillT - KEEP_SECONDS) stills.delete(seq);
  void maybeCall();
}

function onStreamObject(object: { payload: Uint8Array }): void {
  if (object.payload.length === 0) return;
  try {
    onStreamInfo(parseStreamInfo(readJSON(object)));
  } catch (err) {
    log(`ignored a StreamInfo that did not parse: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function onStreamInfo(next: StreamInfo): void {
  info = next;
  if (next.audio.audioSpecificConfig !== audioConfig) {
    levels?.stop();
    levels = new AudioLevels(next.audio.audioSpecificConfig, onLoudness);
    audioConfig = next.audio.audioSpecificConfig;
  }
}

let audioTrackProperties: readonly KeyValuePair[] = [];
function onAudio(object: { properties: KeyValuePair[]; payload: Uint8Array }): void {
  if (!info || !levels) return;
  const us = locTimestampUs(object.properties, { trackProperties: audioTrackProperties });
  if (us === undefined || seenAudio.has(us)) return;
  seenAudio.add(us);
  if (seenAudio.size > 5000) seenAudio.delete(seenAudio.values().next().value!);
  levels.push((us - info.timeOriginUs) / 1e6, object.payload);
}

const subscriber = await connectSupervisedSubscriber({
  getToken: async () => {
    const { token, expiresAt } = await mintCapridToken({ subscribe: [feedPath(gameId)] }, config.caprid.appTokenSeconds);
    return { token, expiresAt: new Date(expiresAt) };
  },
  onStatus: (status) => log(`caprid ${status}`),
});
const namespace = toNamespace(feedPath(gameId));
const onError = (err: unknown) => log(`caprid error ${String(err)}`);
subscriber.want('stream', { namespace, track: config.caprid.tracks.stream, generations: true }, { onObject: onStreamObject, onError });
subscriber.want('stills', { namespace, track: config.caprid.tracks.stills, generations: true }, { onObject: (o) => onStill(o.payload), onError });
subscriber.want(
  'audio',
  { namespace, track: config.caprid.tracks.audio, generations: true },
  { onSubscribed: (ok) => (audioTrackProperties = ok.trackProperties ?? []), onObject: onAudio, onError },
);
log(`detector for ${gameId}${dryRun ? ' (dry run)' : ''}, ${names.home} vs ${names.away}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    levels?.stop();
    subscriber.close();
    process.exit(0);
  });
}
