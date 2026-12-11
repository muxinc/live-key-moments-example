import type { CandidateAccepted, DetectorCandidate, Moment, MomentsDocument } from '../../shared/messages.ts';
import {
  TERMINAL_STATES,
  brandTerms,
  candidateIdFor,
  clipWindow,
  findKeyMomentsParameters,
  mediaIsReady,
  momentFromDetector,
  momentFromRobots,
  parseRobotsMoment,
  rejectionReason,
  rules,
  sortMoments,
  type Range,
} from './candidate.ts';
import type { Job, Mux } from './mux.ts';
import type { CandidateRecord, GameState, Store } from './store.ts';

export type MomentsSink = { publish(document: MomentsDocument): void };

export type EngineDeps = {
  mux: Mux;
  store: Store;
  sink: MomentsSink;
  now?: () => Date;
  log?: (message: string) => void;
};

const MAX_CONSECUTIVE_FAILURES = 10;

export class GameEngine {
  readonly state: GameState;
  private readonly mux: Mux;
  private readonly store: Store;
  private readonly sink: MomentsSink;
  private readonly now: () => Date;
  private readonly log: (message: string) => void;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(state: GameState, deps: EngineDeps) {
    this.state = state;
    this.mux = deps.mux;
    this.store = deps.store;
    this.sink = deps.sink;
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? (() => {});
  }

  get gameId(): string {
    return this.state.game.gameId;
  }

  get isIdle(): boolean {
    return Object.values(this.state.candidates).every((r) => TERMINAL_STATES.includes(r.state) && (r.clip?.deleted ?? true));
  }

  document(): MomentsDocument {
    return { schema: 1, gameId: this.gameId, updatedAt: this.now().toISOString(), moments: sortMoments(this.state.moments) };
  }

  republish(): void {
    this.sink.publish(this.document());
  }

  submit(candidate: DetectorCandidate): CandidateAccepted {
    if (this.state.ended) throw new GameEndedError(this.gameId);
    const id = candidateIdFor(candidate.start);
    const existing = this.state.candidates[id];
    if (existing) return { candidateId: id, state: existing.state };

    const reason = rejectionReason(candidate, this.takenRanges());
    const record: CandidateRecord = {
      id,
      candidate,
      state: reason ? 'rejected' : 'waiting_for_media',
      receivedAt: this.now().toISOString(),
      attempts: 0,
      ...(reason ? { reason } : {}),
    };
    this.state.candidates[id] = record;
    this.store.save(this.state);
    this.log(`candidate ${id} ${record.state}${reason ? ` (${reason})` : ''}`);
    return { candidateId: id, state: record.state };
  }

  private takenRanges(): Range[] {
    const ranges: Range[] = [];
    for (const m of this.state.moments) ranges.push({ start: m.startTime, end: m.endTime }, m.detected);
    for (const r of Object.values(this.state.candidates)) {
      if (r.state !== 'rejected' && !TERMINAL_STATES.includes(r.state)) ranges.push({ start: r.candidate.start, end: r.candidate.end });
    }
    return ranges;
  }

  tick(): Promise<void> {
    return this.serial(async () => {
      let lookup: Promise<{ value: number | null } | { error: unknown }> | undefined;
      const duration = () =>
        (lookup ??= this.activeAssetDuration().then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        ));
      for (const record of Object.values(this.state.candidates)) {
        try {
          await this.advance(record, duration);
          if (record.attempts !== 0) {
            record.attempts = 0;
            this.store.save(this.state);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.log(`candidate ${record.id}: ${message}`);
          if (++record.attempts >= MAX_CONSECUTIVE_FAILURES && !TERMINAL_STATES.includes(record.state)) {
            await this.finish(record, 'published_fallback', `gave up after ${record.attempts} failures in a row: ${message}`);
          } else {
            this.store.save(this.state);
          }
        }
      }
    });
  }

  onJob(candidateId: string, job: Job): Promise<void> {
    return this.serial(async () => {
      const record = this.state.candidates[candidateId];
      if (!record || record.state !== 'robots_running') return;
      if (record.job?.id && record.job.id !== job.id) return;
      await this.settleJob(record, job, 'webhook');
    });
  }

  end(): Promise<void> {
    return this.serial(async () => {
      this.state.ended = true;
      const stream = await this.mux.getLiveStream(this.state.game.liveStreamId);
      if (stream.status === 'active') await this.mux.completeLiveStream(stream.id);
      for (const record of Object.values(this.state.candidates)) {
        if (!TERMINAL_STATES.includes(record.state)) await this.finish(record, 'published_fallback', 'the game ended');
        else await this.deleteClip(record);
      }
      this.store.save(this.state);
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => {});
    return run;
  }

  private async activeAssetDuration(): Promise<number | null> {
    const stream = await this.mux.getLiveStream(this.state.game.liveStreamId);
    if (!stream.activeAssetId) return null;
    return (await this.mux.getAsset(stream.activeAssetId))?.duration ?? null;
  }

  private async advance(record: CandidateRecord, duration: () => Promise<{ value: number | null } | { error: unknown }>): Promise<void> {
    if (TERMINAL_STATES.includes(record.state)) return this.deleteClip(record);
    switch (record.state) {
      case 'waiting_for_media': {
        const found = await duration();
        if ('error' in found) {
          this.log(`active asset lookup failed: ${found.error instanceof Error ? found.error.message : String(found.error)}`);
          return;
        }
        if (mediaIsReady(found.value, record.candidate)) return this.startClip(record);
        const waited = (this.now().getTime() - Date.parse(record.receivedAt)) / 1000;
        if (waited > rules.mediaWaitSeconds) await this.finish(record, 'published_fallback', 'the media never reached the end of the range');
        return;
      }
      case 'clipping':
        return this.checkClip(record);
      case 'robots_running':
        return this.pollJob(record);
    }
  }

  private async startClip(record: CandidateRecord): Promise<void> {
    const window = clipWindow(record.candidate);
    const mayHaveRequested = Boolean(record.clip);
    if (!record.clip) {
      record.clip = { assetId: null, ...window, deleted: false };
      this.store.save(this.state);
    }
    const stream = await this.mux.getLiveStream(this.state.game.liveStreamId);
    const sourceAssetId = stream.activeAssetId;
    if (!sourceAssetId) return;
    const found = record.clip.assetId || !mayHaveRequested ? null : await this.mux.findClip(this.gameId, record.id);
    const adopted = found && found.sourceAssetId === sourceAssetId ? found : null;
    const clip = adopted ?? (await this.mux.createClip({ sourceAssetId, gameId: this.gameId, candidateId: record.id, ...window }));
    record.clip.assetId = clip.id;
    record.state = 'clipping';
    this.store.save(this.state);
    this.log(`candidate ${record.id} clipping ${window.startTime}-${window.endTime} as ${clip.id}`);
    await this.checkClip(record);
  }

  private async checkClip(record: CandidateRecord): Promise<void> {
    const assetId = record.clip?.assetId;
    if (!assetId) return this.finish(record, 'published_fallback', 'the clip was never created');
    const clip = await this.mux.getAsset(assetId);
    if (!clip || clip.status === 'errored') return this.finish(record, 'published_fallback', `the clip ${clip ? 'errored' : 'disappeared'}`);
    if (clip.status !== 'ready') return;
    const existing = record.job?.id ? null : await this.mux.findJobForAsset(assetId);
    const job =
      existing ??
      (record.job?.id
        ? null
        : await this.mux.createFindKeyMomentsJob({
            parameters: findKeyMomentsParameters(assetId, brandTerms(this.state.game.home, this.state.game.away, this.state.game.players)),
            gameId: this.gameId,
            candidateId: record.id,
          }));
    if (job) {
      record.job = { id: job.id, startedAt: this.now().toISOString() };
      record.state = 'robots_running';
      this.store.save(this.state);
      this.log(`candidate ${record.id} robots_running as ${job.id}`);
    }
  }

  private async pollJob(record: CandidateRecord): Promise<void> {
    if (!record.job?.id) return this.finish(record, 'published_fallback', 'the Robots job was never created');
    // A job restored without a start time may have missed its webhook while the backend was down.
    const startedAt = record.job.startedAt ? Date.parse(record.job.startedAt) : 0;
    if ((this.now().getTime() - startedAt) / 1000 < rules.jobPollAfterSeconds) return;
    await this.settleJob(record, await this.mux.getJob(record.job.id), 'poll');
  }

  private async settleJob(record: CandidateRecord, job: Job, seenBy: 'webhook' | 'poll'): Promise<void> {
    if (job.status === 'completed' || job.status === 'errored' || job.status === 'cancelled') {
      this.log(`candidate ${record.id} Robots job ${job.status}, seen by ${seenBy}`);
    }
    if (job.status === 'completed') {
      const clip = record.clip!;
      const robots = parseRobotsMoment(job.outputs, clip.endTime - clip.startTime);
      if (robots) return this.finish(record, 'published', undefined, momentFromRobots(this.gameId, record.id, record.candidate, clip.startTime, robots));
      return this.finish(record, 'published_fallback', `Robots returned no usable moment: ${JSON.stringify(job.outputs).slice(0, 300)}`);
    }
    if (job.status === 'errored' || job.status === 'cancelled') return this.finish(record, 'published_fallback', `the Robots job ${job.status}`);
  }

  private async finish(record: CandidateRecord, state: 'published' | 'published_fallback', reason?: string, moment?: Moment): Promise<void> {
    record.state = state;
    if (reason) record.reason = reason;
    const published = moment ?? momentFromDetector(this.gameId, record.id, record.candidate);
    this.state.moments = this.state.moments.filter((m) => m.id !== published.id).concat(published);
    this.store.save(this.state);
    this.log(`candidate ${record.id} ${state}${reason ? ` (${reason})` : ''}`);
    this.republish();
    await this.deleteClip(record);
  }

  private async deleteClip(record: CandidateRecord): Promise<void> {
    const clip = record.clip;
    if (!clip || clip.deleted) return;
    const assetId = clip.assetId ?? (await this.mux.findClip(this.gameId, record.id))?.id ?? null;
    if (assetId) await this.mux.deleteAsset(assetId);
    clip.deleted = true;
    this.store.save(this.state);
  }
}

export class GameEndedError extends Error {
  constructor(gameId: string) {
    super(`game ${gameId} has ended`);
  }
}
