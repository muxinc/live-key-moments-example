// Create, inspect and delete a Mux live stream for one test game.
//   scripts/mux-env.sh node scripts/mux-test-stream.mjs create test-relay
//   scripts/mux-env.sh node scripts/mux-test-stream.mjs status test-relay
//   scripts/mux-env.sh node scripts/mux-test-stream.mjs delete test-relay
// create writes { liveStreamId, rtmpUrl, streamKey, playbackId } to .secrets/<game>.json
// and never prints the stream key. delete refuses anything that isn't this game's.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { GAME_ID_PATTERN, gamePassthrough, isGame } from '../shared/config.ts';
import { listAll, mux } from './mux-api.mjs';

const [command, gameId] = process.argv.slice(2);
if (!['create', 'status', 'delete'].includes(command) || !GAME_ID_PATTERN.test(gameId ?? '')) {
  console.error('usage: node scripts/mux-test-stream.mjs create|status|delete GAME_ID');
  process.exit(2);
}
const secretsDir = new URL('../.secrets/', import.meta.url);
const secretsFile = new URL(`${gameId}.json`, secretsDir);
const saved = () => (existsSync(secretsFile) ? JSON.parse(readFileSync(secretsFile, 'utf8')) : null);

if (command === 'create') {
  const existing = saved();
  if (existing) {
    console.log(`${gameId} already exists as live stream ${existing.liveStreamId}. Delete it first to start over.`);
    process.exit(0);
  }
  const stream = await mux('POST', '/video/v1/live-streams', {
    playback_policies: ['public'],
    new_asset_settings: { playback_policies: ['public'] },
    passthrough: gamePassthrough(gameId),
    latency_mode: 'standard',
    reconnect_window: 60,
  });
  mkdirSync(secretsDir, { recursive: true });
  writeFileSync(secretsFile, JSON.stringify({
    liveStreamId: stream.id,
    rtmpUrl: 'rtmps://global-live.mux.com:443/app',
    streamKey: stream.stream_key,
    playbackId: stream.playback_ids?.[0]?.id ?? null,
  }, null, 2));
  chmodSync(secretsFile, 0o600);
  console.log(`created live stream ${stream.id} for ${gameId}. Its stream key is in .secrets/${gameId}.json`);
}

if (command === 'status') {
  const id = saved()?.liveStreamId;
  if (!id) throw new Error(`no .secrets/${gameId}.json. Create the stream first.`);
  const stream = await mux('GET', `/video/v1/live-streams/${id}`);
  const asset = stream.active_asset_id ? await mux('GET', `/video/v1/assets/${stream.active_asset_id}`) : null;
  console.log(JSON.stringify({
    liveStreamId: stream.id,
    status: stream.status,
    activeAssetId: stream.active_asset_id ?? null,
    dvrPlaybackId: asset?.playback_ids?.find((p) => p.policy === 'public')?.id ?? null,
    startedAt: asset?.recording_times?.[0]?.started_at ?? null,
    assetDuration: asset?.duration ?? null,
  }, null, 2));
}

if (command === 'delete') {
  const targets = (await listAll('/video/v1/live-streams')).filter((s) => isGame(s.passthrough, gameId));
  for (const stream of targets) {
    if (stream.status === 'active') await mux('PUT', `/video/v1/live-streams/${stream.id}/complete`);
    await mux('DELETE', `/video/v1/live-streams/${stream.id}`);
    console.log(`deleted live stream ${stream.id}`);
  }
  const assets = (await listAll('/video/v1/assets')).filter((a) => isGame(a.passthrough, gameId));
  for (const asset of assets) {
    await mux('DELETE', `/video/v1/assets/${asset.id}`);
    console.log(`deleted asset ${asset.id} (${asset.passthrough})`);
  }
  rmSync(secretsFile, { force: true });
  console.log(`${gameId}: ${targets.length} live streams and ${assets.length} assets deleted`);
}
