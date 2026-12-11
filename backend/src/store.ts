import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CandidateState, DetectorCandidate, Moment } from '../../shared/messages.ts';
import { GAME_ID_PATTERN } from '../../shared/config.ts';

export type CandidateRecord = {
  id: string;
  candidate: DetectorCandidate;
  state: CandidateState;
  receivedAt: string;
  reason?: string;
  clip?: { assetId: string | null; startTime: number; endTime: number; deleted: boolean };
  job?: { id: string | null; startedAt?: string };
  attempts: number;
};

export type GameRecord = {
  gameId: string;
  home: string;
  away: string;
  players: string[];
  liveStreamId: string;
  createdAt: string;
};

export type GameState = {
  game: GameRecord;
  candidates: Record<string, CandidateRecord>;
  moments: Moment[];
  ended: boolean;
};

export type Store = {
  save(state: GameState): void;
  load(gameId: string): GameState | null;
  loadAll(): GameState[];
};

export function createFileStore(dir: string): Store {
  mkdirSync(dir, { recursive: true });
  const fileFor = (gameId: string) => {
    if (!GAME_ID_PATTERN.test(gameId)) throw new Error(`invalid game id ${gameId}`);
    return join(dir, `${gameId}.json`);
  };
  const read = (file: string): GameState | null => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as GameState;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  };
  return {
    save(state) {
      const file = fileFor(state.game.gameId);
      writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
      renameSync(`${file}.tmp`, file);
    },
    load: (gameId) => read(fileFor(gameId)),
    loadAll: () =>
      readdirSync(dir)
        .filter((name) => name.endsWith('.json'))
        .map((name) => read(join(dir, name)))
        .filter((state): state is GameState => state !== null),
  };
}

export function createMemoryStore(): Store {
  const games = new Map<string, string>();
  return {
    save: (state) => void games.set(state.game.gameId, JSON.stringify(state)),
    load: (gameId) => (games.has(gameId) ? (JSON.parse(games.get(gameId)!) as GameState) : null),
    loadAll: () => [...games.values()].map((json) => JSON.parse(json) as GameState),
  };
}
