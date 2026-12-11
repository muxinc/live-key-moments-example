import { readFile } from 'node:fs/promises';
import type { Game, IngestInfo } from '../../shared/messages.ts';

const REQUEST_TIMEOUT_MS = 3000;

export async function fetchGame(backendUrl: string, gameId: string): Promise<Game> {
  return parseGame(await getJson(new URL(`/games/${gameId}`, backendUrl)));
}

export async function fetchIngest(backendUrl: string, gameId: string): Promise<IngestInfo> {
  return parseIngest(await getJson(new URL(`/games/${gameId}/ingest`, backendUrl)));
}

export async function readIngestFile(path: string): Promise<IngestInfo> {
  return parseIngest(parseJson(await readFile(path, 'utf8'), path));
}

export function muxIngestUrl(ingest: IngestInfo): string {
  return `${ingest.rtmpUrl.replace(/\/+$/, '')}/${ingest.streamKey}`;
}

async function getJson(url: URL): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${url.pathname} returned ${res.status}`);
  return parseJson(await res.text(), `GET ${url.pathname}`);
}

// JSON.parse quotes the text around a syntax error, and an ingest body holds the stream key.
function parseJson(text: string, source: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${source} is not valid JSON`);
  }
}

export function parseIngest(value: unknown): IngestInfo {
  const record = asRecord(value, 'ingest');
  const rtmpUrl = field(record, 'rtmpUrl', 'string', 'ingest');
  const streamKey = field(record, 'streamKey', 'string', 'ingest');
  if (!/^rtmps?:\/\//.test(rtmpUrl)) throw new Error('ingest.rtmpUrl is not an rtmp:// or rtmps:// URL');
  if (!streamKey) throw new Error('ingest.streamKey is empty');
  return { rtmpUrl, streamKey };
}

const GAME_STATUSES = ['idle', 'active', 'disabled'] as const;

export function parseGame(value: unknown): Game {
  const record = asRecord(value, 'game');
  const players = record.players;
  if (!Array.isArray(players) || !players.every((p) => typeof p === 'string')) {
    throw new Error('game.players is not a list of strings');
  }
  const status = record.status;
  if (!GAME_STATUSES.includes(status as Game['status'])) throw new Error(`game.status ${JSON.stringify(status)} is unknown`);
  return {
    gameId: field(record, 'gameId', 'string', 'game'),
    home: field(record, 'home', 'string', 'game'),
    away: field(record, 'away', 'string', 'game'),
    players,
    liveStreamId: field(record, 'liveStreamId', 'string', 'game'),
    status: status as Game['status'],
    activeAssetId: nullable(record, 'activeAssetId', 'string', 'game'),
    activeAssetDuration: nullable(record, 'activeAssetDuration', 'number', 'game'),
    dvrPlaybackId: nullable(record, 'dvrPlaybackId', 'string', 'game'),
    startedAt: nullable(record, 'startedAt', 'string', 'game'),
  };
}

type Primitive = { string: string; number: number };

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function field<K extends keyof Primitive>(record: Record<string, unknown>, key: string, type: K, what: string): Primitive[K] {
  const value = record[key];
  if (typeof value !== type) throw new Error(`${what}.${key} is not a ${type}`);
  return value as Primitive[K];
}

function nullable<K extends keyof Primitive>(
  record: Record<string, unknown>,
  key: string,
  type: K,
  what: string,
): Primitive[K] | null {
  return record[key] === null ? null : field(record, key, type, what);
}
