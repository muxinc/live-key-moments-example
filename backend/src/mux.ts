import { clipPassthrough, gamePassthrough, isGame } from '../../shared/config.ts';

export type LiveStream = {
  id: string;
  status: 'idle' | 'active' | 'disabled';
  streamKey: string;
  activeAssetId: string | null;
  passthrough: string | null;
};

export type Asset = {
  id: string;
  status: 'preparing' | 'ready' | 'errored';
  duration: number | null;
  passthrough: string | null;
  publicPlaybackId: string | null;
  startedAt: string | null;
  sourceAssetId: string | null;
};

export type JobStatus = 'pending' | 'processing' | 'completed' | 'errored' | 'cancelled';
export type Job = { id: string; status: JobStatus; outputs: unknown; assetId: string | null };

export type Mux = {
  createLiveStream(gameId: string): Promise<LiveStream>;
  getLiveStream(id: string): Promise<LiveStream>;
  completeLiveStream(id: string): Promise<void>;
  getAsset(id: string): Promise<Asset | null>;
  createClip(args: { sourceAssetId: string; gameId: string; candidateId: string; startTime: number; endTime: number }): Promise<Asset>;
  findClip(gameId: string, candidateId: string): Promise<Asset | null>;
  deleteAsset(id: string): Promise<void>;
  createFindKeyMomentsJob(args: { parameters: unknown; gameId: string; candidateId: string }): Promise<Job>;
  getJob(id: string): Promise<Job>;
  findJobForAsset(assetId: string): Promise<Job | null>;
};

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function parseLiveStream(raw: unknown): LiveStream {
  const o = obj(raw);
  const status = o.status;
  if (typeof o.id !== 'string' || typeof o.stream_key !== 'string') throw new Error('Mux live stream response has no id or stream_key');
  if (status !== 'idle' && status !== 'active' && status !== 'disabled') throw new Error(`unknown live stream status ${String(status)}`);
  return { id: o.id, status, streamKey: o.stream_key, activeAssetId: str(o.active_asset_id), passthrough: str(o.passthrough) };
}

export function parseAsset(raw: unknown): Asset {
  const o = obj(raw);
  const status = o.status;
  if (typeof o.id !== 'string') throw new Error('Mux asset response has no id');
  if (status !== 'preparing' && status !== 'ready' && status !== 'errored') throw new Error(`unknown asset status ${String(status)}`);
  const playbackIds = Array.isArray(o.playback_ids) ? o.playback_ids.map(obj) : [];
  const recording = Array.isArray(o.recording_times) ? obj(o.recording_times[0]) : {};
  return {
    id: o.id,
    status,
    duration: num(o.duration),
    passthrough: str(o.passthrough),
    publicPlaybackId: str(playbackIds.find((p) => p.policy === 'public')?.id),
    startedAt: str(recording.started_at),
    sourceAssetId: str(o.source_asset_id),
  };
}

export function parseJob(raw: unknown): Job {
  const o = obj(raw);
  const status = o.status;
  if (typeof o.id !== 'string') throw new Error('Mux Robots job response has no id');
  if (status !== 'pending' && status !== 'processing' && status !== 'completed' && status !== 'errored' && status !== 'cancelled') {
    throw new Error(`unknown Robots job status ${String(status)}`);
  }
  return { id: o.id, status, outputs: o.outputs ?? null, assetId: str(obj(o.parameters).asset_id) };
}

export class MuxHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createMux(tokenId: string, tokenSecret: string): Mux {
  const auth = 'Basic ' + Buffer.from(`${tokenId}:${tokenSecret}`).toString('base64');

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`https://api.mux.com${path}`, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json: unknown = text ? JSON.parse(text) : null;
    if (!res.ok) throw new MuxHttpError(res.status, `${method} ${path} returned ${res.status}: ${JSON.stringify(obj(json).error ?? json)}`);
    return obj(json).data;
  }

  return {
    async createLiveStream(gameId) {
      return parseLiveStream(
        await call('POST', '/video/v1/live-streams', {
          playback_policies: ['public'],
          new_asset_settings: { playback_policies: ['public'] },
          passthrough: gamePassthrough(gameId),
          latency_mode: 'standard',
          reconnect_window: 60,
        }),
      );
    },
    async getLiveStream(id) {
      return parseLiveStream(await call('GET', `/video/v1/live-streams/${id}`));
    },
    async completeLiveStream(id) {
      await call('PUT', `/video/v1/live-streams/${id}/complete`);
    },
    async getAsset(id) {
      try {
        return parseAsset(await call('GET', `/video/v1/assets/${id}`));
      } catch (err) {
        if (err instanceof MuxHttpError && err.status === 404) return null;
        throw err;
      }
    },
    async createClip({ sourceAssetId, gameId, candidateId, startTime, endTime }) {
      return parseAsset(
        await call('POST', '/video/v1/assets', {
          inputs: [{ url: `mux://assets/${sourceAssetId}`, start_time: startTime, end_time: endTime }],
          playback_policies: ['public'],
          video_quality: 'basic',
          passthrough: clipPassthrough(gameId, candidateId),
        }),
      );
    },
    async findClip(gameId, candidateId) {
      const wanted = clipPassthrough(gameId, candidateId);
      for (let page = 1; page <= 5; page++) {
        const data = await call('GET', `/video/v1/assets?limit=100&page=${page}`);
        const assets = Array.isArray(data) ? data.map(obj) : [];
        const hit = assets.find((a) => a.passthrough === wanted);
        if (hit) return parseAsset(hit);
        if (assets.length < 100) break;
      }
      return null;
    },
    async deleteAsset(id) {
      try {
        await call('DELETE', `/video/v1/assets/${id}`);
      } catch (err) {
        if (!(err instanceof MuxHttpError && err.status === 404)) throw err;
      }
    },
    async createFindKeyMomentsJob({ parameters, gameId, candidateId }) {
      return parseJob(
        await call('POST', '/robots/v1/jobs/find-key-moments', {
          parameters,
          passthrough: clipPassthrough(gameId, candidateId),
        }),
      );
    },
    async getJob(id) {
      return parseJob(await call('GET', `/robots/v1/jobs/find-key-moments/${id}`));
    },
    async findJobForAsset(assetId) {
      const data = await call('GET', `/robots/v1/jobs?workflow=find-key-moments&asset_id=${assetId}&limit=1`);
      const first = Array.isArray(data) ? obj(data[0]) : null;
      if (!first || typeof first.id !== 'string') return null;
      return parseJob(await call('GET', `/robots/v1/jobs/find-key-moments/${first.id}`));
    },
  };
}

export function webhookGameAndCandidate(passthrough: string | null | undefined, gameIds: Iterable<string>): { gameId: string; candidateId: string | null } | null {
  for (const gameId of gameIds) {
    if (!isGame(passthrough, gameId)) continue;
    const match = /(?:^| )candidate=(\S+)/.exec(passthrough ?? '');
    return { gameId, candidateId: match?.[1] ?? null };
  }
  return null;
}
