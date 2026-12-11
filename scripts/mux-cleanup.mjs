// List and clean up what this project created in Mux. Nothing without the
// live-key-moments passthrough prefix is ever touched.
//   scripts/mux-env.sh node scripts/mux-cleanup.mjs --game test-relay          complete its live streams, delete its clips
//   scripts/mux-env.sh node scripts/mux-cleanup.mjs --game test-relay --purge  also delete its streams and recordings
//   scripts/mux-env.sh node scripts/mux-cleanup.mjs --game test-relay --check  exit 1 if one of its streams is live
//   scripts/mux-env.sh node scripts/mux-cleanup.mjs                            list everything of this project's
//   scripts/mux-env.sh node scripts/mux-cleanup.mjs --all [--purge|--check]    act on every game of this project's
// Children always pass --game, because other tests share this Mux environment.
import { parseArgs } from 'node:util';
import { isGame, isOurs } from '../shared/config.ts';
import { isClip, listAll, mux } from './mux-api.mjs';

const { values } = parseArgs({
  options: {
    game: { type: 'string' },
    all: { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    purge: { type: 'boolean', default: false },
  },
});
const scoped = values.game !== undefined || values.all;
const matches = (item) => (values.game ? isGame(item.passthrough, values.game) : isOurs(item.passthrough));

const streams = (await listAll('/video/v1/live-streams')).filter(matches);
const assets = (await listAll('/video/v1/assets')).filter(matches);
for (const s of streams) console.log(`stream ${s.id} ${s.status} ${s.passthrough}`);
for (const a of assets) console.log(`asset  ${a.id} ${a.status}${a.is_live ? ' live' : ''} ${isClip(a) ? 'clip ' : ''}${a.passthrough}`);

const live = streams.filter((s) => s.status === 'active');
if (values.check) {
  if (live.length) {
    console.error(`${live.length} live stream(s) still active`);
    process.exit(1);
  }
  console.log('no live streams');
  process.exit(0);
}
if (!scoped) {
  console.log('listed only. Pass --game GAME_ID, or --all, to act.');
  process.exit(0);
}
for (const s of live) {
  await mux('PUT', `/video/v1/live-streams/${s.id}/complete`);
  console.log(`completed stream ${s.id}`);
}
for (const a of assets.filter((a) => values.purge || isClip(a))) {
  await mux('DELETE', `/video/v1/assets/${a.id}`);
  console.log(`deleted asset ${a.id}`);
}
if (values.purge) {
  for (const s of streams) {
    await mux('DELETE', `/video/v1/live-streams/${s.id}`);
    console.log(`deleted stream ${s.id}`);
  }
}
