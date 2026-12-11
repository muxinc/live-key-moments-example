# Live key moments

An Expo dev build plays a live basketball game from Mux and marks its key
moments on the timeline while the game is still live. A marker appears only
after the viewer's playhead has passed the play.

Four pieces run on one Mac:

- `relay/` takes the RTMP feed from OBS, forwards it to Mux, and publishes
  stills and audio to Caprid.
- `detector/` watches the stills and audio, asks Claude whether a play just
  happened, and posts candidates to the backend.
- `backend/` creates the game's Mux live stream, cuts a clip per candidate,
  runs Robots `find-key-moments` on it, and publishes the moments to Caprid.
- `app/` plays the stream and passes the player each moment the viewer has
  passed. The player marks them on its timeline while its Moments panel is
  open.

`docs/plan.md` explains the design, the message formats and the clock.

## What you need

- macOS with Xcode, an iOS simulator, CocoaPods, Node 24 and ffmpeg.
- The `mux` CLI, signed in to the Mux environment the stream goes to.
  `mux auth status` names it.
- Two Keychain items, read when a program starts and never written to disk:

      security add-generic-password -s app.caprid.com -a api-key -w
      security add-generic-password -s api.anthropic.com -a api-key -w

`scripts/mux-env.sh` hands the Mux token to a command from the CLI's saved
login, and `scripts/keychain-env.sh` does the same for the two keys.

- A Caprid namespace, and a signing key in it whose scope covers
  `<namespace>/live-key-moments`. Neither is a secret. Export both in every
  terminal that runs the backend, the relay, the detector or a check:

      export CAPRID_NAMESPACE=your-namespace
      export CAPRID_KEY_ID=your-signing-key-id

## Install and check

From the root:

    npm install && npm run check
    for d in relay backend detector app; do (cd $d && npm install && npm run check) || break; done

## Run a game

Run each command from the root in its own terminal, in this order. The game
id here is `gsw-lal`. Its teams and roster are in `docs/games/gsw-lal.json`.

1. The backend, on port 4100. It keeps its state in `backend/state/4100/`.

       scripts/mux-env.sh scripts/keychain-env.sh node backend/src/server.ts

2. Mux webhooks, forwarded to the backend. Robots reports a finished job this
   way.

       mux webhooks listen --forward-to http://localhost:4100/webhooks/mux

3. The game. This creates its Mux live stream, so do it once per game.

       curl -X POST localhost:4100/games -H 'content-type: application/json' --data @docs/games/gsw-lal.json

4. The relay, listening for RTMP on port 1935.

       scripts/keychain-env.sh node relay/src/main.ts --game gsw-lal --backend http://localhost:4100

5. The detector.

       scripts/keychain-env.sh node detector/src/main.ts --game gsw-lal --backend http://localhost:4100

6. The source. In OBS, set the server to `rtmp://<this Mac's address>:1935/live`
   and the stream key to `gsw-lal`, then start streaming. The source needs an
   audio track. To push a recorded file instead, here 611 s from 4140 s in:

       scripts/test-source.sh rtmp://localhost:1935/live/gsw-lal 611 "/path/to/game.mp4" 4140

7. The app. Build it once for a simulator:

       cd app
       UDID=<simulator id from xcrun simctl list devices>
       npx expo prebuild --platform ios --no-install && (cd ios && pod install)
       xcodebuild -workspace ios/LiveKeyMoments.xcworkspace -scheme LiveKeyMoments -configuration Debug \
         -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath ios/build
       xcrun simctl install "$UDID" ios/build/Build/Products/Debug-iphonesimulator/LiveKeyMoments.app

   Then start Metro and open the app on it:

       EXPO_PUBLIC_BACKEND_URL=http://localhost:4100 EXPO_PUBLIC_GAME_ID=gsw-lal npx expo start --dev-client --port 8081
       xcrun simctl launch "$UDID" com.mux.livekeymoments --initialUrl http://localhost:8081

   The app waits until the stream has an active asset. The player doesn't
   autoplay, so press play. The green line under the video shows the
   playhead, how many moments arrived and how many are shown.

8. When the game is over, end it. This ends the Mux live stream and deletes
   the game's clips. Then check that nothing is left live, and stop the other
   processes with Ctrl-C.

       curl -X POST localhost:4100/games/gsw-lal/end
       scripts/mux-env.sh node scripts/mux-cleanup.mjs --game gsw-lal --check

   `mux-cleanup.mjs --game gsw-lal --purge` also deletes the game's recorded
   assets. An ended game takes no more candidates, so to run the same game id
   again, purge it, stop the backend and delete `backend/state/4100/gsw-lal.json`
   first, or put a new `gameId` in a copy of the game's JSON. Everything this project creates in Mux has a `passthrough` that
   starts with `live-key-moments`, and the scripts touch nothing else.

## Ports

| Port | What |
| --- | --- |
| 1935 | relay, RTMP in |
| 4100 | backend |
| 8081 | Metro |

Each piece's own checks use 1936, 4110, 8082 and 4120, so they can run next
to a live game.

## Checking one piece on its own

- Relay: `relay/check/feed-check.ts` and `relay/check/clock-check.ts`, against
  a stub backend in `relay/check/game-stub.ts`.
- Detector: `detector/check/fake-feed.ts --file VIDEO` publishes a file to
  Caprid as the relay would, and `detector/src/main.ts --dry-run` judges it
  without the backend. `detector/check/score-replay.ts` replays the score
  trigger with no model calls.
- Backend: `backend/check/run-check.sh` creates a test stream on 4110, posts a
  candidate, and ends the stream.
- App: `npm run mock-backend` in `app/` publishes one moment, and
  `EXPO_PUBLIC_DEBUG_COMMANDS=1` lets a script seek and pause the player
  through `POST /debug/command?seekTo=N&pause=1`.
