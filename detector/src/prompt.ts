import type { Moment, Scoreboard } from '../../shared/messages.ts';

export const SYSTEM_PROMPT = `You watch a live basketball broadcast through still frames and decide whether a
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
trust.`;

export type Frame = { t: number; jpeg: Uint8Array };
export type GameNames = { home: string; away: string; players?: readonly string[] };
export type Reported = Pick<Moment, 'type' | 'startTime' | 'endTime'>;

export type TextBlock = { type: 'text'; text: string };
export type ImageBlock = { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } };
export type UserContent = (TextBlock | ImageBlock)[];

export function formatSeconds(t: number): string {
  return t.toFixed(1);
}

export function describeScoreboard(game: GameNames, scoreboard: Scoreboard | null): string {
  if (!scoreboard) return 'unknown';
  return `${game.home} ${scoreboard.home}, ${game.away} ${scoreboard.away}, Q${scoreboard.period} ${scoreboard.clock}`;
}

export function describeReported(reported: readonly Reported[]): string {
  if (reported.length === 0) return 'none';
  return reported.map((m) => `${formatSeconds(m.startTime)}-${formatSeconds(m.endTime)} ${m.type}`).join('; ');
}

export function buildUserContent(args: { game: GameNames; scoreboard: Scoreboard | null; reported: readonly Reported[]; frames: readonly Frame[] }): UserContent {
  const header = [
    `Game: ${args.game.home} vs ${args.game.away}.`,
    `Scoreboard at the last check: ${describeScoreboard(args.game, args.scoreboard)}.`,
    ...(args.game.players?.length ? [`Roster, in priority order: ${args.game.players.join(', ')}.`] : []),
    `Already reported: ${describeReported(args.reported)}.`,
  ].join('\n');
  const content: UserContent = [{ type: 'text', text: header }];
  for (const frame of args.frames) {
    content.push({ type: 'text', text: `[t=${formatSeconds(frame.t)}]` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(frame.jpeg).toString('base64') } });
  }
  return content;
}

export function selectWindow<T extends { t: number }>(frames: readonly T[], endT: number, seconds: number): T[] {
  return frames.filter((f) => f.t > endT - seconds && f.t <= endT).sort((a, b) => a.t - b.t);
}

// The frames for a call, or null when there are too few. A young stream has fewer frames than a
// full window holds, and that is enough: the window then starts at the first still.
export function framesForCall<T extends { t: number }>(all: readonly T[], endT: number, windowSeconds: number, minFrames: number): T[] | null {
  const frames = selectWindow(all, endT, windowSeconds);
  if (frames.length < 3) return null;
  const oldest = Math.min(...all.map((f) => f.t));
  return frames.length >= minFrames || frames[0]!.t <= oldest ? frames : null;
}
