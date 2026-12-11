import type { AppToken, Game } from '../../shared/messages.ts';

export type PlayableGame = Pick<Game, 'gameId' | 'activeAssetId' | 'dvrPlaybackId'>;

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function stringOrNull(value: unknown, what: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Error(`${what} is not a string or null`);
  return value;
}

export function parseGame(value: unknown): PlayableGame {
  const game = record(value, 'game');
  if (typeof game.gameId !== 'string') throw new Error('game.gameId is not a string');
  return {
    gameId: game.gameId,
    activeAssetId: stringOrNull(game.activeAssetId, 'game.activeAssetId'),
    dvrPlaybackId: stringOrNull(game.dvrPlaybackId, 'game.dvrPlaybackId'),
  };
}

export function parseAppToken(value: unknown): AppToken {
  const body = record(value, 'token response');
  if (typeof body.token !== 'string' || body.token === '') throw new Error('token response has no token');
  if (typeof body.expiresAt !== 'string') throw new Error('token response has no expiresAt');
  return { token: body.token, expiresAt: body.expiresAt };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} answered ${res.status}`);
  return res.json();
}

export async function fetchGame(backendUrl: string, gameId: string): Promise<PlayableGame> {
  return parseGame(await getJson(`${backendUrl}/games/${gameId}`));
}

// Mux can answer the game's playback ID before it serves the playlist; the iOS player then fails and never retries.
export async function isPlaylistReady(playbackId: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(`https://stream.mux.com/${playbackId}.m3u8`);
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchAppToken(backendUrl: string, gameId: string): Promise<AppToken> {
  return parseAppToken(await getJson(`${backendUrl}/games/${gameId}/token`));
}
