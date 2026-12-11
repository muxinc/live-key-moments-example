import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { GAME_ID_PATTERN, config, momentsPath } from '../../shared/config.ts';
import { mintCapridToken } from '../../shared/caprid-token.ts';
import type { AppToken, CreateGameRequest, Game, IngestInfo } from '../../shared/messages.ts';
import { ParseError, parseDetectorCandidate } from './candidate.ts';
import { GameEndedError, GameEngine, type MomentsSink } from './engine.ts';
import { parseJob, webhookGameAndCandidate, type Mux } from './mux.ts';
import type { GameState, Store } from './store.ts';

export type AppDeps = {
  mux: Mux;
  store: Store;
  openSink(gameId: string): MomentsSink;
  mintToken?: typeof mintCapridToken;
  log?: (message: string) => void;
};

export const RTMP_URL = 'rtmps://global-live.mux.com:443/app';

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function parseCreateGame(value: unknown): CreateGameRequest {
  const o = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const { gameId, home, away, players } = o;
  if (typeof gameId !== 'string' || !GAME_ID_PATTERN.test(gameId)) throw new ParseError('gameId must be a lowercase slug');
  if (typeof home !== 'string' || home.trim() === '') throw new ParseError('home must be a non-empty string');
  if (typeof away !== 'string' || away.trim() === '') throw new ParseError('away must be a non-empty string');
  if (players !== undefined && (!Array.isArray(players) || players.some((p) => typeof p !== 'string'))) {
    throw new ParseError('players must be an array of strings');
  }
  return { gameId, home: home.trim(), away: away.trim(), ...(players ? { players: players as string[] } : {}) };
}

export class App {
  readonly engines = new Map<string, GameEngine>();
  private readonly sinks = new Map<string, MomentsSink>();
  private readonly deps: AppDeps;
  private readonly log: (message: string) => void;

  constructor(deps: AppDeps) {
    this.deps = deps;
    this.log = deps.log ?? (() => {});
  }

  restore(): void {
    for (const state of this.deps.store.loadAll()) this.adopt(state);
  }

  private adopt(state: GameState): GameEngine {
    const gameId = state.game.gameId;
    const sink = this.deps.openSink(gameId);
    const engine = new GameEngine(state, { mux: this.deps.mux, store: this.deps.store, sink, log: this.log });
    this.sinks.set(gameId, sink);
    this.engines.set(gameId, engine);
    engine.republish();
    return engine;
  }

  async tickAll(): Promise<void> {
    await Promise.all([...this.engines.values()].filter((e) => !e.isIdle).map((e) => e.tick()));
  }

  async close(): Promise<void> {
    for (const sink of this.sinks.values()) await (sink as { close?: () => Promise<void> }).close?.();
  }

  private engine(gameId: string): GameEngine {
    const engine = this.engines.get(gameId);
    if (!engine) throw new HttpError(404, `no game ${gameId}`);
    return engine;
  }

  private readonly creating = new Map<string, Promise<GameEngine>>();

  private async createGame(request: CreateGameRequest): Promise<{ game: Game; created: boolean }> {
    const existing = this.engines.get(request.gameId);
    if (existing) return { game: await this.buildGame(existing), created: false };
    const inFlight = this.creating.get(request.gameId);
    if (inFlight) return { game: await this.buildGame(await inFlight), created: false };
    const creation = this.newGame(request);
    this.creating.set(request.gameId, creation);
    try {
      return { game: await this.buildGame(await creation), created: true };
    } finally {
      this.creating.delete(request.gameId);
    }
  }

  private async newGame(request: CreateGameRequest): Promise<GameEngine> {
    const stream = await this.deps.mux.createLiveStream(request.gameId);
    const state: GameState = {
      game: {
        gameId: request.gameId,
        home: request.home,
        away: request.away,
        players: request.players ?? [],
        liveStreamId: stream.id,
        createdAt: new Date().toISOString(),
      },
      candidates: {},
      moments: [],
      ended: false,
    };
    this.deps.store.save(state);
    return this.adopt(state);
  }

  private async buildGame(engine: GameEngine): Promise<Game> {
    const { game } = engine.state;
    const stream = await this.deps.mux.getLiveStream(game.liveStreamId);
    const asset = stream.activeAssetId ? await this.deps.mux.getAsset(stream.activeAssetId) : null;
    return {
      gameId: game.gameId,
      home: game.home,
      away: game.away,
      players: game.players,
      liveStreamId: game.liveStreamId,
      status: stream.status,
      activeAssetId: stream.activeAssetId,
      activeAssetDuration: asset?.duration ?? null,
      dvrPlaybackId: asset?.publicPlaybackId ?? null,
      startedAt: asset?.startedAt ?? null,
    };
  }

  private async webhook(body: unknown): Promise<void> {
    const event = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const type = typeof event.type === 'string' ? event.type : '';
    const data = typeof event.data === 'object' && event.data !== null ? (event.data as Record<string, unknown>) : {};
    const target = webhookGameAndCandidate(typeof data.passthrough === 'string' ? data.passthrough : null, this.engines.keys());
    if (!target) return;
    const engine = this.engines.get(target.gameId)!;
    if (/^robots\.v1\.job\.find_key_moments\.(completed|errored|cancelled)$/.test(type) && target.candidateId) {
      await engine.onJob(target.candidateId, parseJob(data));
    } else if (type === 'video.asset.ready' || type === 'video.asset.errored') {
      await engine.tick();
    }
  }

  async handle(req: IncomingMessage, url: URL): Promise<{ status: number; body: unknown }> {
    const parts = url.pathname.split('/').filter(Boolean);
    const method = req.method ?? 'GET';
    const [root, gameId, leaf] = parts;

    if (root === 'webhooks' && gameId === 'mux' && method === 'POST') {
      await this.webhook(await readJson(req));
      return { status: 200, body: { ok: true } };
    }
    if (root !== 'games') throw new HttpError(404, 'not found');

    if (parts.length === 1 && method === 'POST') {
      const { game, created } = await this.createGame(parseCreateGame(await readJson(req)));
      return { status: created ? 201 : 200, body: game };
    }
    if (!gameId || !GAME_ID_PATTERN.test(gameId)) throw new HttpError(404, 'not found');
    const engine = this.engine(gameId);

    if (parts.length === 2 && method === 'GET') return { status: 200, body: await this.buildGame(engine) };
    if (parts.length !== 3) throw new HttpError(404, 'not found');

    if (leaf === 'ingest' && method === 'GET') {
      if (!LOCAL_ADDRESSES.has(req.socket.remoteAddress ?? '')) throw new HttpError(403, 'ingest is only served to localhost');
      const stream = await this.deps.mux.getLiveStream(engine.state.game.liveStreamId);
      const body: IngestInfo = { rtmpUrl: RTMP_URL, streamKey: stream.streamKey };
      return { status: 200, body };
    }
    if (leaf === 'token' && method === 'GET') {
      const mint = this.deps.mintToken ?? mintCapridToken;
      const body: AppToken = await mint({ subscribe: [momentsPath(gameId)] }, config.caprid.appTokenSeconds);
      return { status: 200, body };
    }
    if (leaf === 'candidates' && method === 'POST') {
      const candidate = parseDetectorCandidate(await readJson(req));
      return { status: 202, body: engine.submit(candidate) };
    }
    if (leaf === 'moments' && method === 'GET') return { status: 200, body: engine.document() };
    if (leaf === 'end' && method === 'POST') {
      await engine.end();
      return { status: 200, body: engine.document() };
    }
    throw new HttpError(404, 'not found');
  }

  server(): Server {
    return createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      this.handle(req, url).then(
        ({ status, body }) => send(res, status, body),
        (err: unknown) => {
          if (err instanceof HttpError) return send(res, err.status, { error: err.message });
          if (err instanceof ParseError || err instanceof SyntaxError) return send(res, 400, { error: err.message });
          if (err instanceof GameEndedError) return send(res, 409, { error: err.message });
          this.log(`${req.method} ${url.pathname} failed: ${err instanceof Error ? err.message : String(err)}`);
          send(res, 500, { error: 'internal error' });
        },
      );
    });
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, 'body too large');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
