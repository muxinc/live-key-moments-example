// A stand-in for the real backend, on 4120, for the app's checks.
//   scripts/mux-env.sh scripts/keychain-env.sh node app/check/mock-backend.ts
// GET  /games/test-app          the Game, from `mux-test-stream.mjs status test-app`
// GET  /games/test-app/token    a subscribe-only Caprid token for the moments track
// POST /debug/command?seekTo=N&pause=1  tells the app, which polls GET /debug/command, to seek, pause (1) or play (0)
// It publishes one moment at 30 s to 40 s on games/test-app/moments.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { connectSupervisedPublisher } from '@caprid/relay/node';
import { createDocumentService } from '@caprid/relay/media';
import { config, momentsPath, toNamespace } from '../../shared/config.ts';
import { mintCapridToken } from '../../shared/caprid-token.ts';
import type { AppToken, Game, MomentsDocument } from '../../shared/messages.ts';
import type { DebugCommand } from '../src/useDebugCommands.ts';

const gameId = config.testGames.app;
const port = config.testPorts.appMockBackend;
const root = new URL('../../', import.meta.url).pathname;
const run = promisify(execFile);

type Status = {
  liveStreamId: string;
  status: 'idle' | 'active' | 'disabled';
  activeAssetId: string | null;
  dvrPlaybackId: string | null;
  startedAt: string | null;
  assetDuration: number | null;
};

async function readStatus(): Promise<Status> {
  const { stdout } = await run('node', ['scripts/mux-test-stream.mjs', 'status', gameId], { cwd: root });
  return JSON.parse(stdout) as Status;
}

async function readGame(): Promise<Game> {
  const s = await readStatus();
  return {
    gameId,
    home: 'Home',
    away: 'Away',
    players: [],
    liveStreamId: s.liveStreamId,
    status: s.status,
    activeAssetId: s.activeAssetId,
    activeAssetDuration: s.assetDuration,
    dvrPlaybackId: s.dvrPlaybackId,
    startedAt: s.startedAt,
  };
}

async function readToken(): Promise<AppToken> {
  return mintCapridToken({ subscribe: [momentsPath(gameId)] }, config.caprid.appTokenSeconds);
}

const document: MomentsDocument = {
  schema: 1,
  gameId,
  updatedAt: new Date().toISOString(),
  moments: [
    {
      id: `${gameId}-30.0`,
      type: 'three_pointer',
      importance: 4,
      title: 'Corner Three Flips the Lead',
      summary: 'Corner three puts the home team ahead',
      startTime: 30,
      endTime: 40,
      source: 'robots',
      detected: { start: 31, end: 38 },
    },
  ],
};

const publisher = await connectSupervisedPublisher({
  namespace: toNamespace(momentsPath(gameId)),
  getToken: async () => (await mintCapridToken({ publish: [momentsPath(gameId)] }, config.caprid.appTokenSeconds)).token,
  onStatus: (status, err) => console.log('publisher', status, (err as { code?: string } | undefined)?.code ?? ''),
});
const service = createDocumentService(publisher.registerTrack({ track: config.caprid.tracks.moments }));
service.serve().catch((err) => console.log('document service stopped', err?.code ?? String(err)));
service.update(new TextEncoder().encode(JSON.stringify(document)));

let command: DebugCommand = { id: 0 };

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${port}`);
  const send = (status: number, body: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  try {
    if (req.method === 'GET' && url.pathname === `/games/${gameId}`) return send(200, await readGame());
    if (req.method === 'GET' && url.pathname === `/games/${gameId}/token`) return send(200, await readToken());
    if (req.method === 'GET' && url.pathname === '/debug/command') return send(200, command);
    if (req.method === 'POST' && url.pathname === '/debug/command') {
      const next: DebugCommand = { id: command.id + 1 };
      if (url.searchParams.has('seekTo')) {
        const seekTo = Number(url.searchParams.get('seekTo'));
        if (!Number.isFinite(seekTo)) return send(400, { error: 'seekTo must be a number' });
        next.seekTo = seekTo;
      }
      if (url.searchParams.has('pause')) next.pause = url.searchParams.get('pause') === '1';
      command = next;
      return send(200, command);
    }
    send(404, { error: 'not found' });
  } catch (err) {
    send(500, { error: String(err) });
  }
}).listen(port, () => console.log(`mock backend on http://localhost:${port} for ${gameId}`));

const stop = async () => {
  await publisher.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
