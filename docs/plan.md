# Live key moments plan

An Expo app plays a live basketball game from Mux. Markers for key moments appear on its timeline while the game is still live, and a marker appears only after the viewer's playhead has passed the play. A relay sends the feed to Mux and to Caprid. A detector watches the Caprid feed and asks Claude whether a play happened. The backend clips the play off the live asset and refines it with Mux Robots `find-key-moments`. Then it publishes the moment on Caprid. This file records the two proofs and fixes the contracts the pieces share.

## Both proofs passed

### Proof 1. Robots accepts a clip cut from a still-live asset

**What I ran.** `docs/proofs/proof1-robots-on-live-clip.mjs`, through `scripts/mux-env.sh`, against a Mux development environment on 2026-12-07.

1. It created a live stream with `passthrough` `live-key-moments proof1 …`, `latency_mode` `standard` and public playback.
2. It pushed a 60 s test pattern in a loop with ffmpeg. The pattern has five scenes and a burned-in label `push <ffmpeg PTS>  wall <local time>`.
3. After 60 s of live content, it clipped `start_time: 10`, `end_time: 40` off the stream's active asset, with `video_quality: basic` and public playback.
4. With the clip ready and the stream still live, it sent `find-key-moments` on the clip with `max_moments: 1`, `use_shots: true`, `target_duration { min 6, max 20 }` and the `output_steering` from `docs/detector-prompt.md`.
5. It polled the job and ran `mux webhooks listen --json` alongside to capture the webhooks.

**What came back.**

- The clip asset went from `preparing` to `ready` 2.2 s after the create call.
- At the moment of the request, the live stream's `status` was `active` and the source asset's `is_live` was `true`.
- `POST /robots/v1/jobs/find-key-moments` answered HTTP 202 with `status: "pending"` and `units_consumed: 0`.
- The job reached `completed` 33 s later. The stream's `status` was still `active` at that point.
- `units_consumed` was `2200`.
- The job returned one moment: `title` "Into the Mandelbrot Fractal", `start_time` 2.091, `end_time` 14.091 on the clip. In the source loop, the Mandelbrot scene runs from 12 s to 24 s. The clip starts at asset second 10, so the moment sits at asset 12.091 to 24.091. That matches the scene.
- `mux webhooks listen` delivered `robots.v1.job.find_key_moments.pending`, `.processing` and `.completed`. The completed event carried the full `outputs` and the job's `passthrough`. It also delivered `video.asset.shots.created` and `.ready` for the clip.
- One request failed on the first run, and it matters for the backend. Mux refuses `new_asset_settings.passthrough` with "should be provided as `passthrough` and will returned for both the live stream and its assets". The live stream's own `passthrough` is copied to its recorded asset. A clip does not inherit it.

**What it shows.** Being live is not a reason Robots refuses a clip. A clip of the active asset is an ordinary on-demand asset, ready in about 2 s, and the moments loop can run while the game is live. The stream, its recording and the clip are deleted.

### Proof 2. `@caprid/relay` runs in an Expo dev build over WebSocket

**What I ran.** A throwaway Expo app on SDK 57 (`expo` 57.0.34, `react-native` 0.86.3, `expo-dev-client` 57.0.22). It used `@caprid/relay` 0.8.0 and `@caprid/relay-websocket` 0.8.0. I built it with `npx expo run:ios` (Xcode 27.2) on the iPhone 17 Pro simulator, iOS 26.0. A Node 24 process (`docs/proofs/proof2-server.mjs`) did two jobs. It minted a subscribe-only Client token for the app on `http://localhost:8787/token`. It also published `{ seq, sentAt }` once a second with `connectSupervisedPublisher` over native QUIC on namespace `proof2`, track `ping`. The app (`docs/proofs/proof2-App.tsx`) connected with `connectSupervisedSubscriber` and `createTransport: createWebSocketTransport()`, then called `want('ping', { namespace: ['proof2'], track: 'ping', generations: true })`.

**What came back.**

- The first build failed in `openRelaySession` with "undefined is not a function".
- A probe of the globals at startup found three missing on Hermes. They were `WebTransport`, `crypto.getRandomValues` and `AbortSignal.prototype.throwIfAborted`. Web Streams, `TextEncoder`, `TextDecoder`, `structuredClone`, `DOMException`, `AbortSignal.any`, `Promise.withResolvers` and `URL` are all present.
- With two shims added, the app reported `status live`, `framing websocket` and `subscribed`. It received seq 22 onward. The first object took 862 ms, and the rest took 55 ms to 160 ms from `sentAt`. The screenshot is `docs/proofs/proof2-simulator.png`.
- The two shims are `crypto.getRandomValues` from `expo-crypto`, and a five-line `AbortSignal.prototype.throwIfAborted`. They are in `docs/proofs/proof2-polyfills.ts`.
- I removed the URL polyfill and reloaded. The app reconnected and kept receiving, so `URL` needs no polyfill.
- Metro resolved the packages' `import`-only `exports` with no Metro configuration.
- Once, the WebSocket dropped with `TRANSPORT_ERROR` "the WebSocket session ended: WebSocket connection error". The supervised subscriber was `live` again in about 1 s and delivered seq 35 a second time.

**What it shows.** The app subscribes to Caprid directly. A plain-WebSocket fallback is not needed. The app must load the two shims before `@caprid/relay`. A subscriber can see an object twice after a reconnect, so every Caprid consumer must treat objects as idempotent.

### The player gained live key moments in 0.3.0

On 2026-12-07 the player's latest release was 0.2.0. Its `docs/robots.md` documented `keyMoments` as `{ startTime, endTime, title }` with no live case. `src/MuxVideoControls.tsx` drew key-moment ranges only when `duration > 0`, at `startTime / duration`. On a live stream the timeline is the seekable window, and `src/MuxVideoTVControls.tsx` dropped every marker when `status.isLive`.

So the app first drew its own marker strip under the video. Live support was then added to the player and released as 0.3.0: a live player shows the same Robots controls and timeline marks as on-demand video. The app deleted its strip and passes the moments through the player's `robots` prop alone ("The moment as the app reads it" below).

## Lay out one folder per piece

| Folder | Holds |
| --- | --- |
| `shared/` | `config.ts` (ports, Caprid paths, track names, passthrough helpers), `messages.ts` (every message type below), `stills.ts` (the still payload codec), `caprid-token.ts` (mint a Client token through the Account API), `shared.test.ts` |
| `scripts/` | `mux-env.sh`, `keychain-env.sh`, `mux-api.mjs`, `mux-test-stream.mjs`, `mux-cleanup.mjs`, `test-source.sh` |
| `relay/` | RTMP in, Mux out, Caprid out |
| `detector/` | Caprid in, Claude, candidates to the backend |
| `backend/` | Mux token, games, clips, Robots, webhooks, the moments track, app tokens |
| `app/` | Expo 57 dev build with the Mux player |
| `README.md` | the commands to run each piece, in order |

Every Node piece is TypeScript that Node 24 runs directly (type stripping), with `npm run check` for `tsc --noEmit` and `node --test`. Its `tsconfig.json` extends `../tsconfig.base.json` and includes `../shared`. A piece imports `../shared/config.ts` and the types in `../shared/messages.ts`, with the `.ts` extension. `shared/` has no dependencies, and the root `npm run check` type-checks and tests it. The app adds `../shared` to Metro's `watchFolders`. The relay needs the most design. TypeScript gets no Annex B conversion, so the relay builds AVCC frames and the avcC record itself, and the clock depends on it.

`scripts/mux-test-stream.mjs create|status|delete <game>` manages a test stream with `passthrough` `live-key-moments game=<game>`, the same form the backend uses. `create` writes `{ liveStreamId, rtmpUrl, streamKey, playbackId }` to `.secrets/<game>.json`, a gitignored file, and never prints the key. `delete` completes and deletes that game's streams and every asset of that game, clips included. `scripts/mux-cleanup.mjs --game <game>` completes that game's live streams and deletes its clips. `--purge` also deletes its streams and recordings, and `--check` exits 1 if one is live. Without `--game` or `--all` it only lists. Always pass `--game`, because other tests can share the environment. `scripts/test-source.sh URL [SECONDS] [FILE]` pushes for 120 s by default, then stops. Without a file it sends the test pattern with a quiet tone and a loud 2 s burst every 30 s, so the loudness trigger fires. The video carries the burned-in label `push HH:MM:SS.mmm`. I ran all three against the real API on 2026-12-07 with an idle stream, then deleted it.

## Name the Caprid paths and tracks

Every token is rooted at `<namespace>/live-key-moments`, where `<namespace>` is your Caprid namespace. That is the scope of the signing key the tokens are minted with. `CAPRID_NAMESPACE` and `CAPRID_KEY_ID` name the two. Each Node process mints its own token with `CAPRID_API_KEY` from `scripts/keychain-env.sh`. The app gets a token from the backend. A game is a slug such as `chain-1`. Each piece's checks use their own game: `test-relay`, `test-detector`, `test-backend` or `test-app`.

| Namespace (relative to the root) | Publisher | Track | Payload | Subscribers |
| --- | --- | --- | --- | --- |
| `games/<game>/feed` | relay | `stream` | `StreamInfo` JSON, latest-wins (`createDocumentService`) | detector |
| `games/<game>/feed` | relay | `stills` | one still per object | detector |
| `games/<game>/feed` | relay | `audio` | LOC, AAC-LC, one frame per group | detector |
| `games/<game>/feed` | relay | `video` | LOC, H.264 AVCC, one GOP per group | none in this project |
| `games/<game>/feed` | relay | `catalog` | MSF catalog (`buildMsfCatalog`) | none in this project |
| `games/<game>/moments` | backend | `moments` | `MomentsDocument` JSON, latest-wins | app |

Publishers use the supervised connections, so subscribers `want()` with `generations: true`. Grants are the least each piece needs:

- The relay gets `put: ['games/<game>/feed']`.
- The detector gets `get: ['games/<game>/feed']`.
- The backend gets `put: ['games/<game>/moments']`.
- The app gets `get: ['games/<game>/moments']`, valid for 10 minutes.

The relay builds `stream`, `stills` and `audio` first, because the moments loop needs them. `video` and `catalog` come second. No piece here reads them.

### The messages on the feed

`StreamInfo` describes the feed. The relay publishes it again whenever a value changes.

```json
{
  "schema": 1,
  "gameId": "chain-1",
  "relayStartedAt": "2026-12-07T23:47:35.305Z",
  "timeOriginUs": 1796687255305000,
  "stills": { "perSecond": 1, "width": 640, "height": 360 },
  "audio": { "codec": "mp4a.40.2", "sampleRate": 48000, "channels": 2, "audioSpecificConfig": "EZA=" }
}
```

A still is binary. The first 4 bytes are a big-endian header length. The UTF-8 JSON header follows, then the JPEG bytes. `shared/stills.ts` encodes and decodes it. The relay drops every object property except the LOC timestamp, so the header lives in the payload.

```json
{ "t": 1835.0, "seq": 1835, "width": 640, "height": 360 }
```

An audio frame is a raw AAC-LC access unit with no ADTS header. Its LOC timestamp is `timeOriginUs + t * 1e6`, so `t = (timestampUs - timeOriginUs) / 1e6`. The relay declares `locTrackProperties()` when it registers the track. Without that declaration the relay overwrites the timestamp with its arrival time. No Caprid SDK decodes audio in Node. The detector adds ADTS headers from `audioSpecificConfig` and pipes the frames through ffmpeg to get PCM for its loudness trigger.

### A detector candidate

The detector posts each model answer with `"moment": true` to the backend. The body is the output schema in `docs/detector-prompt.md`, unchanged.

```json
{
  "moment": true,
  "type": "three_pointer",
  "start": 1841.0,
  "end": 1853.0,
  "importance": 4,
  "summary": "Corner three puts the home team ahead",
  "scoreboard": { "home": 57, "away": 56, "period": 2, "clock": "2:48" },
  "evidence": "Score went from 54-56 to 57-56 between t=1846.3 and t=1847.0"
}
```

### The moment as the backend publishes it

Each change republishes the whole list as one object. A late joiner gets the relay's latest group without a location filter, so one read gives it every moment. The list holds finished moments only, ordered by `startTime`.

```json
{
  "schema": 1,
  "gameId": "chain-1",
  "updatedAt": "2026-12-08T01:02:03.000Z",
  "moments": [
    {
      "id": "chain-1-1841.0",
      "type": "three_pointer",
      "importance": 4,
      "title": "Corner Three Flips the Lead",
      "summary": "Corner three puts the home team ahead",
      "startTime": 1843.2,
      "endTime": 1855.9,
      "source": "robots",
      "detected": { "start": 1841.0, "end": 1853.0 }
    }
  ]
}
```

`startTime` and `endTime` are seconds since the stream started. With `source: "robots"`, they are the Robots moment's times plus the clip's `start_time`, and the title is Robots' title. With `source: "detector"`, Robots returned no moment or failed, and the times and title come from the detector's range and summary. `type` and `importance` always come from the detector.

### The moment as the app reads it

The app keeps `highWater`, the furthest `currentTime` the player has reached. It passes the player only moments with `endTime <= highWater`:

```ts
{ startTime: m.startTime, endTime: m.endTime, title: m.title, description: m.summary, score: m.importance / 5 }
```

Seeking back does not hide a marker the viewer has already passed. Comparing `endTime` never spoils a play's outcome. Comparing `startTime` instead would show a marker as soon as the viewer reaches the play.

The app passes that list to the player as `robots={{ keyMoments }}`. Until player 0.3.0 it also drew its own strip directly under the video, because the player drew no timeline marks on live. On 2026-12-08 the app deleted the strip and moved to stock React Native, since from 0.3.0 the player no longer needs react-native-tvos in a phone app. One thing differs from the strip. The player draws key-moment marks only while its Moments panel is open, by its existing design, so a viewer opens the panel to see them.

## Fix the backend's routes and every port

The backend listens on `4100`. Mux webhooks reach it through `mux webhooks listen --forward-to http://localhost:4100/webhooks/mux`.

| Route | Caller | Does |
| --- | --- | --- |
| `POST /games` `{ gameId, home, away, players? }` | a README step | Creates the Mux live stream with `passthrough` `live-key-moments game=<gameId>`, public playback, `latency_mode: standard` and `reconnect_window: 60` |
| `GET /games/:gameId` | app, detector, relay | Returns the `Game` in `shared/messages.ts`, `{ gameId, home, away, players, liveStreamId, status, activeAssetId, activeAssetDuration, dvrPlaybackId, startedAt }`, with no secrets. The relay reads `activeAssetDuration` to offset `t` after a reconnect |
| `GET /games/:gameId/ingest` | relay | Returns `{ rtmpUrl, streamKey }`, and only to requests from localhost |
| `GET /games/:gameId/token` | app | Returns `{ token, expiresAt }`, subscribe-only on `games/<gameId>/moments` |
| `POST /games/:gameId/candidates` | detector | Takes a candidate and returns 202 `{ candidateId, state }` |
| `GET /games/:gameId/moments` | checks, debugging | Returns the current `MomentsDocument` |
| `POST /games/:gameId/end` | a README step | Completes the live stream and deletes every clip it still holds |
| `POST /webhooks/mux` | `mux webhooks listen` | Handles Robots job and asset events. It ignores every event whose `passthrough` doesn't start with `live-key-moments`, because the listener forwards the whole environment |

The backend keeps one state machine per candidate. The states are `rejected`, `waiting_for_media`, `clipping`, `robots_running`, `published` and `published_fallback`.

1. It rejects a candidate with `importance` below 3, or one whose range overlaps a published moment by more than half.
2. It waits until the active asset's `duration` is at least `end + 8`. That is the clip's 5 s of padding plus 3 s, because the relay's checks measured Mux's `duration` running up to 2.033 s ahead of the recorded media.
3. It clips `max(0, start - 5)` to `end + 5` with `end_time` always set, `video_quality: basic`, public playback and `passthrough` `live-key-moments game=<gameId> candidate=<id>`.
4. When the clip is ready, it runs `find-key-moments` with the parameters in `docs/detector-prompt.md`. `brand_terms` come from the game's team and player names.
5. On `robots.v1.job.find_key_moments.completed` with a moment, it publishes with `source: "robots"`. On `.errored`, or on a completion with no moment, it publishes with `source: "detector"`.
6. It deletes the clip as soon as the job reaches any terminal state.

The backend writes its state to `backend/state/<gameId>.json`, a gitignored file, so a restart keeps its moments.

| Port | Listener | Used for |
| --- | --- | --- |
| 1935 | relay | RTMP from OBS or `scripts/test-source.sh`, at `rtmp://<mac>:1935/live/<gameId>` |
| 4100 | backend | HTTP for the relay, the detector, the app and the webhook forwarder |
| 8081 | Metro | the app's dev build |
| 1936 | relay, in its checks | RTMP |
| 4110 | backend, in its checks | HTTP |
| 8082, 4120 | the app's checks | Metro, and the app's mock backend |

The detector opens no port.

## Count every time in seconds on the active asset's timeline

"Seconds since the stream started" means seconds on the timeline of the live stream's active asset. A clip's `start_time` and `end_time` use that timeline, so it is the one Robots results come back on. Each piece gets it as follows.

- **Relay.** One ffmpeg process reads the source once and writes every output: FLV to Mux with the streams copied, the stills, and the audio and video for Caprid. All outputs share one timestamp origin. A still's `t` is its PTS minus the PTS of the first video frame sent to Mux. Proof 1 measured this directly. A clip cut at asset 10 s opens on the burned-in label `push 00:00:09.933`, and asset 30 s shows `push 00:00:29.933` (`docs/proofs/proof1-clip-at-0s.png`, `docs/proofs/proof1-asset-at-30s.png`). Asset seconds equal the pusher's PTS within two frames.
- **Detector.** It uses only the `t` on stills and the `t` derived from audio timestamps. The prompt tells the model to answer with times printed on the frames. The detector never reads the wall clock for a time range.
- **Backend.** It passes the detector's `start` and `end` straight to the clip, then adds the clip's `start_time` to Robots' times. Proof 1 checked this arithmetic. Clip-relative 2.091 to 14.091 plus 10 is asset 12.091 to 24.091, the Mandelbrot scene.
- **App.** It plays the active asset's playback ID, `dvrPlaybackId`. It does not play the live stream's playback ID. In proof 1 the asset's playlist was `#EXT-X-PLAYLIST-TYPE:EVENT` from segment 0. Its first `PROGRAM-DATE-TIME`, `23:47:38.067Z`, equals the asset's `recording_times[0].started_at`. The live stream's playlist was a 7-segment window that started at media sequence 16, so its time 0 is not the stream's start. The player reports `currentTime` from `AVPlayer.currentTime()` (`ios/MuxVideoView.swift:822`). On an `EVENT` playlist that should be asset seconds. That last step was inferred, and the app's clock check verified it.

They agree because every number descends from the frames Mux recorded. None comes from a wall clock. Wall clocks disagree here. Mux's `started_at` was about 2 s after the pusher's wall time at PTS 0, so labelling stills by wall clock would shift every moment by that much. The relay still records `relayStartedAt`, for diagnostics only.

## Check each piece on its own

Each piece is checked without the others. Each check below needs only Mux, Caprid and the piece itself. Every check ends by deleting what it created, and `scripts/mux-cleanup.mjs --check` passes.

**Relay.** Create the stream with `scripts/mux-test-stream.mjs create test-relay`. Run the relay on 1936 with `--ingest-file .secrets/test-relay.json`. Push `scripts/test-source.sh rtmp://localhost:1936/live/test-relay`. Then run `relay/check/feed-check.ts --game test-relay --seconds 60`.

- It passes when at least 55 stills arrive with strictly increasing `t`, and when audio covers at least 55 s.
- It passes when the last still's `t` is within 3 s of the last audio `t`, and when `StreamInfo` arrives.
- `relay/check/clock-check.ts` saves the stills at `t` 20 and 40 next to Mux thumbnails at `time=20` and `time=40`. It passes when the burned-in labels match within 0.1 s.

**Detector.** `detector/check/fake-feed.ts` publishes `stream`, `stills` and `audio` on `games/test-detector/feed` from a local video file, exactly to the contract above. The detector runs with `--dry-run` and prints candidates instead of posting them. Unit tests cover the trigger, the prompt assembly and the schema validation. On the test pattern the check passes when every model call returns `"moment": false`. The test pattern checks the plumbing only. The detector's judgment needs a recorded game.

**Backend.** Run it on 4110 with `mux webhooks listen --forward-to http://localhost:4110/webhooks/mux`. Create game `test-backend` and push `scripts/test-source.sh` straight to its ingest. After 60 s, post the candidate `{ start: 20, end: 32, importance: 4 }`. Then run `backend/check/moments-check.ts --game test-backend`.

- It passes when one moment arrives with `startTime` between 15 and 37.
- It passes when `GET` on the clip returns 404.
- It passes when a subscriber that starts after the publish also receives the document.
- Unit tests cover the state machine, the overlap rule and the time arithmetic.

**App.** Create `test-app` with `scripts/mux-test-stream.mjs` and push the test source to Mux. `app/check/mock-backend.ts` on 4120 serves `GET /games/test-app` and `/token`. It publishes a `MomentsDocument` with one moment at 30 s to 40 s. On the simulator, three screenshots must hold.

1. At a playhead of 35 s, no marker shows.
2. At 41 s, the marker shows.
3. After a seek back to 20 s, the marker still shows.

The clock check compares the app's `currentTime` with the burned-in label in a screenshot. It passes within 1 s.

The full chain runs after all three pass.

## What a moment costs, and when clips go

| Item per moment | Basis | Cost |
| --- | --- | --- |
| Clip input | `basic` quality input is free | $0 |
| Clip storage | 16 s to 30 s at $0.0024 per minute-month (720p). `basic` has a one-month minimum | $0.0006 to $0.0012 |
| Shots on the clip | Robots generated them in proof 1. Mux lists shots at $0.001 per input minute | at most $0.0005 |
| `find-key-moments` job | 2,000 units per job plus 400 per minute. Proof 1 measured 2,200 units for 30 s. $0.01 per 1,000 units after the first 100,000 units a month | about $0.022 |
| Total | | about $0.024 |

The first 100,000 Robots units each month cover about 45 moments. The detector's Claude call is per trigger, not per moment. That cost is an estimate I haven't measured. A 640x360 still is 299 image tokens. One call with 20 stills (one a second over 20 s) is about 7,000 input tokens. On `claude-opus-5-5` at $4 and $20 per million tokens, that is about $0.05 with output. With 80 stills it is about $0.12. The live stream itself is billed at the plus input rate, $0.025 a minute at 720p, which is about $3.75 for a 2.5-hour game.

Measured on 2026-12-07, on the last 10 minutes of the recorded game with the settled score trigger: 20 calls used 155,756 input and 6,512 output tokens. On `claude-opus-5-5` that is about $0.75 for the 10 minutes, about $0.04 a call and about $4.50 an hour of game. The first, noisier trigger made 38 calls in the same 10 minutes. The full chain run on the same 10 minutes, with the score trigger after its recall fix, made 34 calls for 264,854 input and 10,229 output tokens, about $1.26, or about $7.50 an hour at the pace of a close finish.

The backend deletes each clip as soon as its Robots job reaches a terminal state, and any leftover clip at `POST /games/:gameId/end`. The moment's times are on the live asset, so nothing plays a clip. With the one-month minimum, deleting early saves no money. It keeps the shared environment clean.

## Decisions

1. The project has its own Caprid signing key, scoped to `<namespace>/live-key-moments`, so its tokens reach nothing else in the namespace. Nothing here holds the key's secret. Tokens are minted through the Account API with the API key from the Keychain.
2. `scripts/keychain-env.sh` mirrors `scripts/mux-env.sh` for `CAPRID_API_KEY` and `ANTHROPIC_API_KEY` and prints nothing.
3. The backend owns the Mux live stream. The relay gets its stream key from `GET /games/:gameId/ingest`, so the Mux token lives only in the backend.
4. The relay publishes one still a second and makes the rate a flag, `--stills-per-second`. `docs/detector-prompt.md` asks for three or four a second. The detector reads the rate from `StreamInfo`, so the switch is one flag.
5. The detector uses `claude-opus-5-5` with structured outputs (`output_config.format`) and an explicit `effort`. It turns on the refusal fallback.
6. Moments travel as one latest-wins document per game. A late joiner gets the whole list in one object, and a duplicate delivery is harmless.
7. `latency_mode` is `standard`. The app reads the asset's DVR playlist, whose lag behind live does not depend on that mode.
8. The test source is a recording of a Lakers at Warriors game, which is not part of this repository. It is 4,751 s (79 min) of 1080p H.264 High at 29.97 fps, with AAC-LC at 44.1 kHz stereo. It was played at Chase Center, so the Warriors are home. `docs/games/gsw-lal.json` holds the `POST /games` body. `players` lists all 16 names, alternating teams. `brand_terms` takes the two team names and the first 8 players, four from each team, and the detector's prompt gets the whole roster. `scripts/test-source.sh URL SECONDS FILE START` pushes it at 720p from START seconds in, and the full run starts at 4140 s, in the fourth quarter.
9. ESPN's score bar sits at the bottom center for the whole game, with the away team (LAL) on the left and home (GS) on the right. As fractions of the frame, which hold at any resolution, the bar spans x 0.24 to 0.75 and y 0.885 to 0.977. Its score row is y 0.889 to 0.926. In that row the away score is x 0.372 to 0.443, the home score x 0.513 to 0.581, and the period and game clock x 0.596 to 0.714. I measured these on the 1080p frame at 1800 s (`LAL 46, GS 42, 2nd 2:41`) and checked them at 600, 3000 and 4500 s. A change in either score region between stills is the score-digit trigger.

## Risks

- A relay restart, or an OBS reconnect, starts a new PTS origin while Mux continues the same asset. The relay must then offset `t` by the asset's duration at the reconnect, which it reads from `GET /games/:gameId`. The relay's checks include one disconnect.
- The hosted Caprid relay documents no bandwidth or session quotas, and Caprid's docs have no pricing page. A 2.5-hour game at 720p is untested there.
- `mux webhooks listen --forward-to` is a development path. Proof 1 used `--json`. The backend's check, `backend/check/run-check.sh`, exercises the forwarding.
- The relay keeps cached groups for about 30 s after its last subscriber leaves. The moments document survives because the backend's `createDocumentService` sends it again on each new subscription.
