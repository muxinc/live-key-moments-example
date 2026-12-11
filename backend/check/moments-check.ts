// Waits for a moment on the game's Caprid track, then checks it.
//   scripts/mux-env.sh scripts/keychain-env.sh node backend/check/moments-check.ts --game test-backend
// It watches Mux for this game's clips while it waits, so it can confirm the backend deleted the one it cut.
import { parseArgs } from 'node:util';
import { connectSupervisedSubscriber } from '@caprid/relay/node';
import { readJSON } from '@caprid/relay';
import { config, isGame, momentsPath, toNamespace } from '../../shared/config.ts';
import type { AppToken, MomentsDocument } from '../../shared/messages.ts';

const { values } = parseArgs({
  options: {
    game: { type: 'string' },
    backend: { type: 'string', default: `http://localhost:${config.testPorts.backend}` },
    timeout: { type: 'string', default: '240' },
  },
});
if (!values.game) throw new Error('usage: moments-check.ts --game GAME_ID');
const game: string = values.game;
const { MUX_TOKEN_ID, MUX_TOKEN_SECRET } = process.env;
if (!MUX_TOKEN_ID || !MUX_TOKEN_SECRET) throw new Error('run through scripts/mux-env.sh');
const auth = 'Basic ' + Buffer.from(`${MUX_TOKEN_ID}:${MUX_TOKEN_SECRET}`).toString('base64');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const failures: string[] = [];
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'pass' : 'FAIL'} ${label}`);
  if (!ok) failures.push(label);
};

async function muxAssets(): Promise<{ id: string; passthrough: string | null }[]> {
  const res = await fetch('https://api.mux.com/video/v1/assets?limit=100', { headers: { authorization: auth } });
  const body = (await res.json()) as { data: { id: string; passthrough?: string }[] };
  return body.data.filter((a) => isGame(a.passthrough, game)).map((a) => ({ id: a.id, passthrough: a.passthrough ?? null }));
}

async function subscribe(label: string, onDocument: (doc: MomentsDocument) => void) {
  const mint = async () => {
    const res = await fetch(`${values.backend}/games/${game}/token`);
    if (!res.ok) throw new Error(`token route returned ${res.status}`);
    const { token, expiresAt } = (await res.json()) as AppToken;
    return { token, expiresAt: new Date(expiresAt) };
  };
  const subscriber = await connectSupervisedSubscriber({ getToken: mint });
  subscriber.want(
    label,
    { namespace: toNamespace(momentsPath(game)), track: config.caprid.tracks.moments, generations: true },
    { onObject: (object) => onDocument(readJSON(object) as MomentsDocument), onError: (err) => console.log(`${label} error ${String(err)}`) },
  );
  return subscriber;
}

let latest: MomentsDocument | undefined;
const early = await subscribe('early', (doc) => (latest = doc));

const clipIds = new Set<string>();
const deadline = Date.now() + Number(values.timeout) * 1000;
while (Date.now() < deadline && !(latest && latest.moments.length > 0)) {
  for (const asset of await muxAssets()) if (asset.passthrough?.includes(' candidate=')) clipIds.add(asset.id);
  await sleep(2000);
}

check(Boolean(latest && latest.moments.length === 1), `one moment arrived (${latest?.moments.length ?? 0})`);
const moment = latest?.moments[0];
if (moment) {
  console.log(`moment ${moment.id} ${moment.source} "${moment.title}" ${moment.startTime}-${moment.endTime} detected ${moment.detected.start}-${moment.detected.end}`);
  check(moment.startTime >= 15 && moment.startTime <= 37, `startTime ${moment.startTime} is between 15 and 37`);
}
check(clipIds.size > 0, `saw ${clipIds.size} clip(s) of this game while waiting`);
for (const id of clipIds) {
  let status = 0;
  for (let i = 0; i < 10 && status !== 404; i++) {
    status = (await fetch(`https://api.mux.com/video/v1/assets/${id}`, { headers: { authorization: auth } })).status;
    if (status !== 404) await sleep(1000);
  }
  check(status === 404, `GET on clip ${id} returns 404 (${status})`);
}

let late: MomentsDocument | undefined;
const lateSubscriber = await subscribe('late', (doc) => (late = doc));
for (let i = 0; i < 30 && !late; i++) await sleep(1000);
check(Boolean(late && late.moments.length === 1 && late.moments[0]?.id === moment?.id), 'a subscriber that started after the publish also received the document');

early.close();
lateSubscriber.close();
console.log(failures.length === 0 ? 'moments-check passed' : `moments-check FAILED: ${failures.join('; ')}`);
process.exit(failures.length === 0 ? 0 : 1);
