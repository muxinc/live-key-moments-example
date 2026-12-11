// Stands in for the backend's GET /games/:gameId while no backend runs, from the test stream's live status.
//   scripts/mux-env.sh node relay/check/game-stub.ts --game test-relay
// It listens on a free port on 127.0.0.1 and prints its URL, for the relay's --backend.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { parseArgs } from 'node:util';
import { GAME_ID_PATTERN } from '../../shared/config.ts';
import type { Game } from '../../shared/messages.ts';

const { values } = parseArgs({ options: { game: { type: 'string' } } });
const gameId = values.game ?? '';
if (!GAME_ID_PATTERN.test(gameId)) {
  console.error('usage: scripts/mux-env.sh node relay/check/game-stub.ts --game GAME_ID');
  process.exit(2);
}

type TestStreamStatus = {
  liveStreamId: string;
  status: Game['status'];
  activeAssetId: string | null;
  dvrPlaybackId: string | null;
  startedAt: string | null;
  assetDuration: number | null;
};

async function readGame(): Promise<Game> {
  const { stdout } = await promisify(execFile)('node', ['scripts/mux-test-stream.mjs', 'status', gameId]);
  const status = JSON.parse(stdout) as TestStreamStatus;
  return {
    gameId,
    home: 'Test Home',
    away: 'Test Away',
    players: [],
    liveStreamId: status.liveStreamId,
    status: status.status,
    activeAssetId: status.activeAssetId,
    activeAssetDuration: status.assetDuration,
    dvrPlaybackId: status.dvrPlaybackId,
    startedAt: status.startedAt,
  };
}

const server = createServer((req, res) => {
  if (req.method !== 'GET' || req.url !== `/games/${gameId}`) {
    res.writeHead(404).end();
    return;
  }
  readGame().then(
    (game) => {
      console.log(`${new Date().toISOString()} GET ${req.url}: ${game.status}, activeAssetDuration ${game.activeAssetDuration}`);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(game));
    },
    (error: Error) => {
      console.log(`${new Date().toISOString()} GET ${req.url}: ${error.message}`);
      res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: error.message }));
    },
  );
});
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address() as { port: number };
  console.log(`game stub for ${gameId} on http://127.0.0.1:${port}`);
});
