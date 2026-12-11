import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../../shared/config.ts';
import type { Game, IngestInfo } from '../../shared/messages.ts';
import { type RelayOptions, USAGE, parseRelayArgs } from './args.ts';
import { fetchGame, fetchIngest, muxIngestUrl, readIngestFile } from './backend.ts';
import { openFeed } from './feed.ts';
import { ffmpegArgs } from './ffmpeg.ts';
import { runSession } from './session.ts';
import { sessionStart } from './timeline.ts';

const RETRY_MS = 2000;

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

let options: RelayOptions;
try {
  options = parseRelayArgs(process.argv.slice(2));
} catch (error) {
  console.error(`${message(error)}\n${USAGE}`);
  process.exit(2);
}

const shutdown = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    log(`${signal}: stopping`);
    shutdown.abort();
  });
}

const feed = openFeed(options.gameId, options.stillsPerSecond, log);
const listenUrl = `rtmp://0.0.0.0:${options.port}/live/${options.gameId}`;
let sentSeconds: number | undefined;

for (let session = 1; !shutdown.signal.aborted; session++) {
  let ingest: IngestInfo;
  try {
    ingest = options.ingest.from === 'file' ? await readIngestFile(options.ingest.path) : await fetchIngest(options.ingest.url, options.gameId);
  } catch (error) {
    log(`session ${session}: no Mux ingest (${message(error)}), retrying`);
    await pause();
    continue;
  }
  log(`session ${session}: listening on ${listenUrl}`);
  const args = ffmpegArgs({
    listenUrl,
    muxUrl: muxIngestUrl(ingest),
    stills: { perSecond: options.stillsPerSecond, width: config.stills.width, height: config.stills.height },
  });
  const result = await runSession({
    args,
    secrets: [ingest.streamKey],
    startSeconds: () => startSeconds(session, sentSeconds),
    feed,
    log,
    signal: shutdown.signal,
  });
  sentSeconds = result.endSeconds ?? sentSeconds;
  const failure = result.failure === undefined ? '' : `, Caprid feed failed: ${message(result.failure)}`;
  log(`session ${session}: ffmpeg exited (${result.exit})${failure}; video ended at t ${result.endSeconds ?? 'none'}`);
  if (!result.connected) await pause();
}

await feed.close();
log('stopped');

async function startSeconds(session: number, sent: number | undefined): Promise<number> {
  let game: Game | undefined;
  if (options.backendUrl) {
    try {
      game = await fetchGame(options.backendUrl, options.gameId);
    } catch (error) {
      log(`session ${session}: could not read the game (${message(error)}), so t continues from what this relay sent`);
    }
  }
  const start = sessionStart(game, sent);
  const duration = game ? String(game.activeAssetDuration) : 'unread';
  log(`session ${session}: source connected, t starts at ${start} s (activeAssetDuration ${duration}, this relay's video ended at ${sent ?? 'none'})`);
  return start;
}

async function pause() {
  await sleep(RETRY_MS, undefined, { signal: shutdown.signal }).catch(() => {});
}
