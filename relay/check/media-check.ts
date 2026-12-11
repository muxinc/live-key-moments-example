// Subscribe to a game's video and catalog tracks for a while and check what a player would decode from them.
//   scripts/keychain-env.sh node relay/check/media-check.ts --game test-relay --seconds 20
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { locTimestampUs, parseMsfCatalog } from '@caprid/moq-media';
import { type MoqtObject, connectSupervisedSubscriber } from '@caprid/relay/node';
import { mintCapridToken } from '../../shared/caprid-token.ts';
import { GAME_ID_PATTERN, config, feedPath, toNamespace } from '../../shared/config.ts';

const { values } = parseArgs({ options: { game: { type: 'string' }, seconds: { type: 'string', default: '20' } } });
const gameId = values.game ?? '';
const seconds = Number(values.seconds);
if (!GAME_ID_PATTERN.test(gameId) || !(seconds > 0)) {
  console.error('usage: scripts/keychain-env.sh node relay/check/media-check.ts --game GAME_ID --seconds 20');
  process.exit(2);
}

const path = feedPath(gameId);
const namespace = toNamespace(path);
const { tracks } = config.caprid;
const subscriber = await connectSupervisedSubscriber({
  getToken: async () => (await mintCapridToken({ subscribe: [path] }, 600)).token,
});

const errors: string[] = [];
let videoTrackProperties: MoqtObject['properties'] = [];
let videoNamespace: string[] = [];
const groups = new Map<number, { first: MoqtObject; objects: number }>();
let videoObjects = 0;
let untimed = 0;
let badAvcc = 0;
let catalogNamespace: string[] = [];
let catalog: ReturnType<typeof parseMsfCatalog> | undefined;

subscriber.want('video', { namespace, track: tracks.video, generations: true }, {
  onSubscribed: (subscribed, target) => {
    videoTrackProperties = subscribed.trackProperties;
    videoNamespace = target.namespace;
  },
  onObject: (object) => {
    if (object.status !== 'normal') return;
    videoObjects++;
    if (locTimestampUs(object.properties, { trackProperties: videoTrackProperties }) === undefined) untimed++;
    if (!nalTypes(object.payload)) badAvcc++;
    const group = groups.get(object.groupId);
    if (group) group.objects++;
    else groups.set(object.groupId, { first: object, objects: 1 });
  },
  onError: (error) => errors.push(`video: ${String(error)}`),
});
subscriber.want('catalog', { namespace, track: tracks.catalog, generations: true }, {
  onSubscribed: (_subscribed, target) => {
    catalogNamespace = target.namespace;
  },
  onObject: (object) => {
    if (object.status !== 'normal') return;
    try {
      catalog = parseMsfCatalog(object.payload, { catalogNamespace });
    } catch (error) {
      errors.push(`catalog: ${String(error)}`);
    }
  },
  onError: (error) => errors.push(`catalog: ${String(error)}`),
});

console.log(`subscribed to the video and catalog of ${path} for ${seconds} s`);
await sleep(seconds * 1000);
subscriber.close();

// Every group but the first, which may have been joined mid-GOP, must open on an IDR frame.
const whole = [...groups.values()].slice(1);
const openOnIdr = whole.filter(({ first }) => nalTypes(first.payload)?.includes(5)).length;
const video = catalog?.tracks.find((t) => t.name === tracks.video);
const audio = catalog?.tracks.find((t) => t.name === tracks.audio);
// Caprid drops every object property but the LOC timestamp, so a decoder's avcC comes from the catalog alone.
const avcC = video?.initData;
const avcCCodec = avcC && avcC.length > 6 && avcC[0] === 1 && (avcC[4] & 3) === 3 ? `avc1.${Buffer.from(avcC.subarray(1, 4)).toString('hex').toUpperCase()}` : undefined;
const rules: [string, boolean][] = [
  [`video objects arrived: ${videoObjects} in ${groups.size} groups`, videoObjects > 0 && groups.size > 1],
  [`every object has a LOC timestamp: ${untimed} without`, videoObjects > 0 && untimed === 0],
  [`every payload is length-prefixed H.264: ${badAvcc} not`, videoObjects > 0 && badAvcc === 0],
  [`each whole group opens on an IDR frame: ${openOnIdr} of ${whole.length}`, whole.length > 0 && openOnIdr === whole.length],
  [`catalog lists video ${video?.codec} and audio ${audio?.codec} ${audio?.samplerate} Hz`, video?.codec?.startsWith('avc1.') === true && audio?.codec === 'mp4a.40.2'],
  [`catalog video initData is an avcC with 4-byte NAL lengths for ${avcCCodec}`, avcCCodec !== undefined && avcCCodec === video?.codec],
  [
    `catalog tracks are in the namespace they are served in: ${video?.namespace.join('/')} vs ${videoNamespace.join('/')}`,
    !!video && video.namespace.join('/') === videoNamespace.join('/'),
  ],
];
for (const [rule, ok] of rules) console.log(`${ok ? 'PASS' : 'FAIL'} ${rule}`);
for (const error of errors) console.log(`error ${error}`);
process.exit(rules.every(([, ok]) => ok) ? 0 : 1);

/** The NAL unit types of a payload of 4-byte length-prefixed NAL units, or undefined when the lengths don't add up. */
function nalTypes(payload: Uint8Array): number[] | undefined {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const types: number[] = [];
  for (let at = 0; at < payload.byteLength; ) {
    if (at + 5 > payload.byteLength) return undefined;
    const length = view.getUint32(at);
    if (length === 0 || at + 4 + length > payload.byteLength) return undefined;
    types.push(payload[at + 4] & 0x1f);
    at += 4 + length;
  }
  return types.length ? types : undefined;
}
