import { parseArgs } from 'node:util';
import { GAME_ID_PATTERN, config } from '../../shared/config.ts';

export type IngestSource = { from: 'backend'; url: string } | { from: 'file'; path: string };

export type RelayOptions = {
  gameId: string;
  port: number;
  ingest: IngestSource;
  /** Where the relay reads `GET /games/:gameId` at each session start, or undefined to count its own seconds. */
  backendUrl: string | undefined;
  stillsPerSecond: number;
};

export const USAGE =
  'usage: node relay/src/main.ts --game GAME_ID [--port 1935] ' +
  '[--backend http://localhost:4100 | --ingest-file .secrets/GAME_ID.json] [--stills-per-second 1]';

export function parseRelayArgs(argv: string[]): RelayOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      game: { type: 'string' },
      port: { type: 'string', default: String(config.ports.relayRtmp) },
      backend: { type: 'string' },
      'ingest-file': { type: 'string' },
      'stills-per-second': { type: 'string', default: String(config.stills.perSecond) },
    },
    strict: true,
  });
  const gameId = values.game ?? '';
  if (!GAME_ID_PATTERN.test(gameId)) throw new Error(`--game must match ${GAME_ID_PATTERN}`);
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be a TCP port number');
  const stillsPerSecond = Number(values['stills-per-second']);
  if (!(stillsPerSecond > 0 && stillsPerSecond <= 30)) throw new Error('--stills-per-second must be above 0 and at most 30');
  const ingestFile = values['ingest-file'];
  const backendUrl = values.backend ?? (ingestFile ? undefined : `http://localhost:${config.ports.backend}`);
  if (backendUrl !== undefined && !/^https?:\/\//.test(backendUrl)) throw new Error('--backend must be an http(s) URL');
  const ingest: IngestSource = ingestFile ? { from: 'file', path: ingestFile } : { from: 'backend', url: backendUrl! };
  return { gameId, port, ingest, backendUrl, stillsPerSecond };
}
