import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';

const DIR = new URL('.', import.meta.url).pathname;
const LOG = `${DIR}proof1.log`;
const STATE = `${DIR}state.json`;
const SOURCE = `${DIR}../media/test-pattern-60s.mp4`;
const TAG = `live-key-moments proof1 ${new Date().toISOString()}`;

const auth = 'Basic ' + Buffer.from(`${process.env.MUX_TOKEN_ID}:${process.env.MUX_TOKEN_SECRET}`).toString('base64');
const state = {};
const saveState = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
const log = (label, value) => {
  const line = `${new Date().toISOString()} ${label}${value === undefined ? '' : ' ' + JSON.stringify(value)}`;
  appendFileSync(LOG, line + '\n');
  console.log(line.length > 400 ? line.slice(0, 400) + '…' : line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function mux(method, path, body) {
  const res = await fetch(`https://api.mux.com${path}`, {
    method,
    headers: { authorization: auth, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

function redactStream(data) {
  const { stream_key, ...rest } = data;
  return { ...rest, stream_key: stream_key ? '<redacted>' : undefined };
}

let ffmpeg;
async function main() {
  const created = await mux('POST', '/video/v1/live-streams', {
    playback_policies: ['public'],
    new_asset_settings: { playback_policies: ['public'] },
    passthrough: TAG,
    latency_mode: 'standard',
    reconnect_window: 30,
  });
  if (created.status >= 300) throw new Error(`create stream ${created.status} ${JSON.stringify(created.json)}`);
  const stream = created.json.data;
  state.liveStreamId = stream.id;
  saveState();
  log('stream.created', redactStream(stream));

  state.ffmpegStartedAt = new Date().toISOString();
  ffmpeg = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-re', '-stream_loop', '-1', '-i', SOURCE,
    '-vf', "drawtext=fontfile=/System/Library/Fonts/Supplemental/Arial.ttf:fontsize=48:fontcolor=white:box=1:boxcolor=black@0.6:x=20:y=20:text='push %{pts\\:hms}  wall %{localtime\\:%T}'",
    '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '2500k', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
    '-f', 'flv', `rtmps://global-live.mux.com:443/app/${stream.stream_key}`,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  ffmpeg.stderr.on('data', (d) => appendFileSync(LOG, `ffmpeg: ${d}`));
  ffmpeg.on('exit', (code) => log('ffmpeg.exit', { code }));
  log('ffmpeg.spawned', { at: state.ffmpegStartedAt });

  let live;
  for (let i = 0; i < 90; i++) {
    live = (await mux('GET', `/video/v1/live-streams/${stream.id}`)).json.data;
    if (live.status === 'active' && live.active_asset_id) break;
    await sleep(2000);
  }
  if (live.status !== 'active') throw new Error(`stream never went active: ${live.status}`);
  state.activeAt = new Date().toISOString();
  state.activeAssetId = live.active_asset_id;
  saveState();
  log('stream.active', redactStream(live));

  log('waiting 60s of live content');
  await sleep(60_000);

  const source = (await mux('GET', `/video/v1/assets/${live.active_asset_id}`)).json.data;
  log('source.asset.before-clip', source);

  const clipReq = {
    inputs: [{ url: `mux://assets/${live.active_asset_id}`, start_time: 10, end_time: 40 }],
    playback_policies: ['public'],
    video_quality: 'basic',
    passthrough: `${TAG} clip`,
  };
  const clipRes = await mux('POST', '/video/v1/assets', clipReq);
  log('clip.create.response', clipRes);
  if (clipRes.status >= 300) throw new Error('clip create failed');
  const clipId = clipRes.json.data.id;
  state.clipAssetId = clipId;
  saveState();

  let clip;
  const clipT0 = Date.now();
  for (let i = 0; i < 180; i++) {
    clip = (await mux('GET', `/video/v1/assets/${clipId}`)).json.data;
    if (clip.status !== 'preparing') break;
    await sleep(2000);
  }
  state.clipReadyMs = Date.now() - clipT0;
  saveState();
  log('clip.settled', { ms: state.clipReadyMs, clip });
  if (clip.status !== 'ready') throw new Error(`clip status ${clip.status}`);

  const liveAtRequest = (await mux('GET', `/video/v1/live-streams/${stream.id}`)).json.data;
  const sourceAtRequest = (await mux('GET', `/video/v1/assets/${live.active_asset_id}`)).json.data;
  log('at-request.stream', { status: liveAtRequest.status, active_asset_id: liveAtRequest.active_asset_id });
  log('at-request.source-asset', { status: sourceAtRequest.status, is_live: sourceAtRequest.is_live, duration: sourceAtRequest.duration });

  const jobReq = {
    parameters: {
      asset_id: clipId,
      max_moments: 1,
      use_shots: true,
      target_duration: { min: 6, max: 20 },
      output_steering: {
        selection_strategy: 'story_beats',
        title_style: 'punchy',
        audience: 'NBA fans catching up on a live game',
        rubric_priorities: ['emotional_intensity', 'clarity_in_isolation'],
      },
    },
    passthrough: `${TAG} job`,
  };
  const jobRes = await mux('POST', '/robots/v1/jobs/find-key-moments', jobReq);
  state.jobRequestedAt = new Date().toISOString();
  log('job.create.response', jobRes);
  if (jobRes.status >= 300) throw new Error('job create failed');
  const jobId = jobRes.json.data.id;
  state.jobId = jobId;
  saveState();

  let job;
  const jobT0 = Date.now();
  const liveDeadline = Date.now() + 6 * 60_000;
  for (;;) {
    job = (await mux('GET', `/robots/v1/jobs/find-key-moments/${jobId}`)).json.data;
    if (['completed', 'errored', 'cancelled'].includes(job.status)) break;
    if (Date.now() > liveDeadline) { log('job still running after 6 min, ending stream anyway', { status: job.status }); break; }
    await sleep(5000);
  }
  state.jobSettledMs = Date.now() - jobT0;
  saveState();
  const stillLive = (await mux('GET', `/video/v1/live-streams/${stream.id}`)).json.data.status;
  log('job.settled', { ms: state.jobSettledMs, streamStatusAtSettle: stillLive, job });
}

async function cleanup() {
  if (ffmpeg && ffmpeg.exitCode === null) ffmpeg.kill('SIGINT');
  await sleep(3000);
  if (state.liveStreamId) {
    log('cleanup.complete', (await mux('PUT', `/video/v1/live-streams/${state.liveStreamId}/complete`)).status);
  }
}

try {
  await main();
} catch (err) {
  log('error', String(err?.stack ?? err));
} finally {
  await cleanup();
  log('done', state);
}
