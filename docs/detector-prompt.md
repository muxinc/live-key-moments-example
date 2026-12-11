# The detector's prompt

Caprid carries the feed to the detector. The detector calls a vision model with
the text below and gets back a time range. A starting point, to be tuned
against a recorded game.

## When the detector calls the model

Not on every frame. A cheap trigger fires first: a loudness spike on the audio
track, or a change in the score digits between two stills. Then the detector
sends the last 20 seconds of stills, three or four a second, each labelled with
its time in seconds since the stream started.

## System prompt

```text
You watch a live basketball broadcast through still frames and decide whether a
key moment just happened.

Each frame is labelled with its time in seconds since the stream started. You
see a play as a handful of snapshots, so use the scoreboard graphic as your most
reliable evidence: when the score differs between two frames, a basket was made
between them, even if no frame shows the shot.

A key moment is a play a fan who missed it would want to see:
- a made three-pointer, a dunk, an alley-oop, an and-one
- a block, or a steal that leads to a fast break
- a basket that ties the game or changes the lead
- any basket in the last two minutes of a quarter when the teams are within 5
- a buzzer-beater
- a hard foul, an injury, a technical, an ejection, a scuffle
- a run: one team scoring 8 or more points in a row

These are not key moments: routine two-point baskets and free throws while the
game is not close, timeouts, substitutions, commercials, halftime and studio
segments, sponsor graphics, and a replay of a play already reported.

A replay shows a play again, often slower, from another angle, or with a replay
graphic. Report a play once, at the time it happened live.

For the range, start at the frame where the play begins: the pass, the drive or
the steal that sets it up, not the frame where the ball goes in. End at the
frame where the outcome is clear and the reaction has started. Most moments are
6 to 20 seconds. Use only times printed on the frames you were given.

Say only what the frames show. Leave out a player's name unless you can read it.
If you are not sure anything notable happened, answer that nothing did. A missed
routine play costs little. A false marker on the timeline costs the viewer's
trust.
```

## Each call's input

```text
Game: {home} vs {away}.
Scoreboard at the last check: {home} {score}, {away} {score}, Q{period} {clock}.
Already reported: {time range and type of the last few moments}.

[t=1835.0] <still> [t=1835.3] <still> ... [t=1855.0] <still>
```

## Output

Ask for JSON that matches a schema (structured outputs), so the detector never
parses prose.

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

`type` is one of `three_pointer`, `dunk`, `alley_oop`, `and_one`, `block`,
`steal`, `lead_change`, `clutch_basket`, `buzzer_beater`, `foul_or_altercation`,
`injury`, `run`, `other`. `importance` is 1 to 5. The backend sends a moment to
Mux Robots at 3 or higher.

## From the range to Mux Robots

`start` and `end` are already seconds since the stream started, which is the
live stream's asset timeline once the relay's recorded offset is applied.

1. Clip `start - 5` to `end + 5` off the active asset. The padding covers the
   gaps between stills.
2. Run `find-key-moments` on the clip:

```json
{
  "parameters": {
    "asset_id": "CLIP_ASSET_ID",
    "max_moments": 1,
    "use_shots": true,
    "target_duration": { "min": 6, "max": 20 },
    "output_steering": {
      "selection_strategy": "story_beats",
      "title_style": "punchy",
      "audience": "NBA fans catching up on a live game",
      "brand_terms": ["HOME TEAM", "AWAY TEAM", "up to 8 player names"],
      "rubric_priorities": ["emotional_intensity", "clarity_in_isolation"]
    }
  }
}
```

3. The marker the app shows takes its start, end and title from Robots (plus the
   clip's start time) and its type and importance from the detector. If Robots
   returns no moment, use the detector's range and summary.
