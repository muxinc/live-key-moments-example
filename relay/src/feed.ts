import { avcCodecString, buildMsfCatalog, locProperties, locTrackProperties } from '@caprid/moq-media';
import { type FrameOutcome, createDocumentService, createFrameWriter, mediaTrackProperties } from '@caprid/relay/media';
import { type SupervisedPublisher, connectSupervisedPublisher } from '@caprid/relay/node';
import { mintCapridToken } from '../../shared/caprid-token.ts';
import { config, feedPath, toNamespace } from '../../shared/config.ts';
import type { StreamInfo } from '../../shared/messages.ts';
import { encodeStill } from '../../shared/stills.ts';
import { readAacLcConfig } from './aac.ts';
import { stillSeq } from './timeline.ts';

const TOKEN_SECONDS = 3600;
const STATS_INTERVAL_MS = 30_000;
// The source's GOP is unknown until it connects; 2 s is Mux's recommended keyframe interval for live ingest.
const KEYFRAME_INTERVAL_US = 2_000_000;
// ffmpeg probes a new source for about 3.5 s, then writes all of it at once. The backlog holds that burst.
const STARTUP_BURST_SECONDS = 10;
const AAC_FRAMES_PER_SECOND = 48;
const MAX_VIDEO_FRAMES_PER_SECOND = 60;

/** The Caprid side of the relay. Every `t` is seconds on the active asset's timeline. */
export type Feed = {
  videoConfig(avcC: Uint8Array): void;
  audioConfig(audioSpecificConfig: Uint8Array): void;
  video(t: number, key: boolean, avcc: Uint8Array): void;
  audio(t: number, frame: Uint8Array): void;
  still(t: number, jpeg: Uint8Array): void;
  close(): Promise<void>;
};

/**
 * Opens the Caprid side without waiting for it. Mux must not depend on Caprid, so frames that arrive before the first
 * publisher generation is up are dropped and counted, and the relay never blocks on the connection.
 */
export function openFeed(gameId: string, stillsPerSecond: number, log: (line: string) => void): Feed {
  const path = feedPath(gameId);
  const { tracks } = config.caprid;
  const stop = new AbortController();
  let sinks: ReturnType<typeof attach> | undefined;

  const opening = connectSupervisedPublisher({
    namespace: toNamespace(path),
    signal: stop.signal,
    getToken: async () => (await mintCapridToken({ publish: [path] }, TOKEN_SECONDS)).token,
    onStatus: (status, error) => log(`caprid: publisher ${status}${error ? ` (${String(error)})` : ''}`),
    onGeneration: () => publishCatalog(),
  }).then(
    (publisher) => {
      sinks = attach(publisher);
      publishStreamInfo();
      publishCatalog();
    },
    (error) => {
      if (!stop.signal.aborted) log(`caprid: publisher failed (${String(error)}); Mux keeps the source without Caprid`);
    },
  );

  function attach(publisher: SupervisedPublisher) {
    const mediaTrack = (track: string, kind: 'audio' | 'video') => {
      const trackProperties = [...locTrackProperties(), ...mediaTrackProperties(kind, { keyframeIntervalUs: KEYFRAME_INTERVAL_US })];
      return publisher.registerTrack({ track, trackProperties });
    };
    const stream = createDocumentService(publisher.registerTrack({ track: tracks.stream }));
    const catalog = createDocumentService(publisher.registerTrack({ track: tracks.catalog }));
    for (const [name, service] of [[tracks.stream, stream], [tracks.catalog, catalog]] as const) {
      service.serve({ signal: stop.signal }).catch((error) => {
        if (!stop.signal.aborted) log(`caprid: ${name} track ended (${String(error)})`);
      });
    }
    return {
      publisher,
      stream,
      catalog,
      writers: {
        stills: createFrameWriter(publisher.registerTrack({ track: tracks.stills }), { grouping: 'frame', maxBacklog: STARTUP_BURST_SECONDS * stillsPerSecond }),
        audio: createFrameWriter(mediaTrack(tracks.audio, 'audio'), { grouping: 'frame', maxBacklog: STARTUP_BURST_SECONDS * AAC_FRAMES_PER_SECOND }),
        video: createFrameWriter(mediaTrack(tracks.video, 'video'), { maxBacklog: STARTUP_BURST_SECONDS * MAX_VIDEO_FRAMES_PER_SECOND }),
      },
    };
  }

  const outcomes = new Map<string, number>();
  const count = (key: string) => outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
  const counter = (track: string) => (outcome: FrameOutcome) => count(`${track} ${outcome.kind}`);
  const ignoreClosed = () => {};
  const stats = setInterval(() => {
    if (outcomes.size === 0) return;
    log(`caprid: last ${STATS_INTERVAL_MS / 1000} s ${[...outcomes].map(([key, n]) => `${key} ${n}`).join(', ')}`);
    outcomes.clear();
  }, STATS_INTERVAL_MS);
  stats.unref();

  let timeOriginUs: number | undefined;
  let avcC: Uint8Array | undefined;
  let audio: { info: StreamInfo['audio']; bytes: Uint8Array } | undefined;
  let publishedInfo = '';
  let publishedCatalog = '';

  const locTimestampUs = (t: number) => {
    timeOriginUs ??= Math.round(Date.now() * 1000 - t * 1e6);
    publishStreamInfo();
    return Math.round(timeOriginUs + t * 1e6);
  };

  function publishStreamInfo() {
    if (!sinks || timeOriginUs === undefined || !audio) return;
    const info: StreamInfo = {
      schema: 1,
      gameId,
      relayStartedAt: new Date(timeOriginUs / 1000).toISOString(),
      timeOriginUs,
      stills: { perSecond: stillsPerSecond, width: config.stills.width, height: config.stills.height },
      audio: audio.info,
    };
    const json = JSON.stringify(info);
    if (json === publishedInfo) return;
    publishedInfo = json;
    sinks.stream.update(new TextEncoder().encode(json));
    log(`caprid: stream info ${json}`);
  }

  // A catalog names the namespace its tracks are served in, and a supervised publisher serves each generation in its own.
  function publishCatalog() {
    const namespace = sinks?.publisher.generation?.namespace;
    if (!sinks || !namespace || !avcC || !audio) return;
    const key = `${namespace.join('/')} ${base64(avcC)} ${base64(audio.bytes)}`;
    if (key === publishedCatalog) return;
    publishedCatalog = key;
    sinks.catalog.update(
      buildMsfCatalog({
        namespace,
        video: { name: tracks.video, codec: avcCodecString(avcC), initData: avcC },
        audio: {
          name: tracks.audio,
          codec: audio.info.codec,
          samplerate: audio.info.sampleRate,
          channelConfig: String(audio.info.channels),
          initData: audio.bytes,
        },
        generatedAt: Date.now(),
      }),
    );
  }

  return {
    videoConfig(record) {
      avcC = record;
      publishCatalog();
    },
    audioConfig(bytes) {
      const info = { codec: 'mp4a.40.2', ...readAacLcConfig(bytes), audioSpecificConfig: base64(bytes) } as const;
      audio = { info, bytes };
      publishStreamInfo();
      publishCatalog();
    },
    video(t, key, avcc) {
      const timestampUs = locTimestampUs(t);
      if (!sinks) return void count('video before Caprid connected');
      const properties = locProperties(timestampUs, key && avcC ? { videoConfig: avcC } : {});
      sinks.writers.video.write({ payload: avcc, key, properties, timestampUs }).then(counter('video'), ignoreClosed);
    },
    audio(t, frame) {
      const timestampUs = locTimestampUs(t);
      if (!sinks) return void count('audio before Caprid connected');
      sinks.writers.audio.write({ payload: frame, key: true, properties: locProperties(timestampUs), timestampUs }).then(counter('audio'), ignoreClosed);
    },
    still(t, jpeg) {
      if (!sinks) return void count('stills before Caprid connected');
      const header = { t, seq: stillSeq(t, stillsPerSecond), width: config.stills.width, height: config.stills.height };
      sinks.writers.stills.write({ payload: encodeStill(header, jpeg), key: true }).then(counter('stills'), ignoreClosed);
    },
    async close() {
      clearInterval(stats);
      stop.abort();
      await opening;
      if (!sinks) return;
      await Promise.all(Object.values(sinks.writers).map((writer) => writer.close()));
      await sinks.publisher.close();
    },
  };
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}
