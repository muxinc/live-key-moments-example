import type {
  CandidateState,
  DetectorCandidate,
  Importance,
  Moment,
  MomentType,
  Scoreboard,
} from '../../shared/messages.ts';

export const MOMENT_TYPES: readonly MomentType[] = [
  'three_pointer', 'dunk', 'alley_oop', 'and_one', 'block', 'steal', 'lead_change',
  'clutch_basket', 'buzzer_beater', 'foul_or_altercation', 'injury', 'run', 'other',
];

export const rules = {
  minImportance: 3,
  padSeconds: 5,
  mediaMarginSeconds: 3,
  maxOverlapShare: 0.5,
  maxRangeSeconds: 120,
  mediaWaitSeconds: 300,
  // The completed webhook settles a job. Polling only covers a missed one.
  jobPollAfterSeconds: 60,
  brandTermMaxLength: 40,
  brandTermMaxCount: 10,
  brandTermsMaxTotal: 240,
  maxPlayerNames: 8,
} as const;

export class ParseError extends Error {}

type Obj = Record<string, unknown>;

function asObject(value: unknown, what: string): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ParseError(`${what} must be an object`);
  return value as Obj;
}

function asString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new ParseError(`${what} must be a string`);
  return value;
}

function asSeconds(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ParseError(`${what} must be a non-negative number of seconds`);
  }
  return value;
}

function parseScoreboard(value: unknown): Scoreboard | null {
  if (value === null || value === undefined) return null;
  const o = asObject(value, 'scoreboard');
  const num = (key: string) => {
    const n = o[key];
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new ParseError(`scoreboard.${key} must be a number`);
    return n;
  };
  return { home: num('home'), away: num('away'), period: num('period'), clock: asString(o.clock, 'scoreboard.clock') };
}

export function parseDetectorCandidate(value: unknown): DetectorCandidate {
  const o = asObject(value, 'candidate');
  if (o.moment !== true) throw new ParseError('candidate.moment must be true');
  const type = asString(o.type, 'type');
  if (!(MOMENT_TYPES as readonly string[]).includes(type)) throw new ParseError(`unknown type ${type}`);
  const start = asSeconds(o.start, 'start');
  const end = asSeconds(o.end, 'end');
  if (end <= start) throw new ParseError('end must be after start');
  if (end - start > rules.maxRangeSeconds) throw new ParseError(`range is longer than ${rules.maxRangeSeconds} s`);
  const importance = o.importance;
  if (!Number.isInteger(importance) || (importance as number) < 1 || (importance as number) > 5) {
    throw new ParseError('importance must be an integer from 1 to 5');
  }
  return {
    moment: true,
    type: type as MomentType,
    start,
    end,
    importance: importance as Importance,
    summary: asString(o.summary, 'summary'),
    scoreboard: parseScoreboard(o.scoreboard),
    evidence: asString(o.evidence, 'evidence'),
  };
}

export type Range = { start: number; end: number };

export function overlapSeconds(a: Range, b: Range): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

export function overlapsTooMuch(candidate: Range, others: readonly Range[]): boolean {
  const length = candidate.end - candidate.start;
  return others.some((other) => overlapSeconds(candidate, other) > length * rules.maxOverlapShare);
}

export function rejectionReason(candidate: DetectorCandidate, taken: readonly Range[]): string | null {
  if (candidate.importance < rules.minImportance) return `importance ${candidate.importance} is below ${rules.minImportance}`;
  if (overlapsTooMuch(candidate, taken)) return 'overlaps a moment already reported by more than half';
  return null;
}

export function clipWindow(candidate: Range): { startTime: number; endTime: number } {
  return { startTime: Math.max(0, candidate.start - rules.padSeconds), endTime: candidate.end + rules.padSeconds };
}

export function mediaIsReady(activeAssetDuration: number | null, candidate: Range): boolean {
  return activeAssetDuration !== null && activeAssetDuration >= candidate.end + rules.padSeconds + rules.mediaMarginSeconds;
}

export function candidateIdFor(start: number): string {
  return `c${start.toFixed(1)}`;
}

export function momentIdFor(gameId: string, candidateId: string): string {
  return `${gameId}-${candidateId.slice(1)}`;
}

export type RobotsMoment = { title: string; startTime: number; endTime: number };

export function parseRobotsMoment(outputs: unknown, clipDuration: number | null): RobotsMoment | null {
  if (typeof outputs !== 'object' || outputs === null) return null;
  const moments = (outputs as Obj).moments;
  if (!Array.isArray(moments) || moments.length === 0) return null;
  const first = moments[0] as Obj | null;
  if (typeof first !== 'object' || first === null) return null;
  const { title, start_time: startTime, end_time: endTime } = first;
  if (typeof title !== 'string' || title.trim() === '') return null;
  if (typeof startTime !== 'number' || typeof endTime !== 'number') return null;
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime < 0 || endTime <= startTime) return null;
  if (clipDuration !== null && endTime > clipDuration + 1) return null;
  return { title: title.trim(), startTime, endTime };
}

export function momentFromRobots(
  gameId: string,
  candidateId: string,
  candidate: DetectorCandidate,
  clipStartTime: number,
  robots: RobotsMoment,
): Moment {
  return {
    id: momentIdFor(gameId, candidateId),
    type: candidate.type,
    importance: candidate.importance,
    title: robots.title,
    summary: candidate.summary,
    startTime: round(clipStartTime + robots.startTime),
    endTime: round(clipStartTime + robots.endTime),
    source: 'robots',
    detected: { start: candidate.start, end: candidate.end },
  };
}

export function momentFromDetector(gameId: string, candidateId: string, candidate: DetectorCandidate): Moment {
  return {
    id: momentIdFor(gameId, candidateId),
    type: candidate.type,
    importance: candidate.importance,
    title: candidate.summary,
    summary: candidate.summary,
    startTime: candidate.start,
    endTime: candidate.end,
    source: 'detector',
    detected: { start: candidate.start, end: candidate.end },
  };
}

function round(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

export function brandTerms(home: string, away: string, players: readonly string[]): string[] {
  const names = [home, away, ...players.slice(0, rules.maxPlayerNames)]
    .map((name) => name.trim())
    .filter((name) => name !== '' && name.length <= rules.brandTermMaxLength);
  const out: string[] = [];
  let total = 0;
  for (const name of names) {
    if (out.length === rules.brandTermMaxCount || total + name.length > rules.brandTermsMaxTotal) break;
    out.push(name);
    total += name.length;
  }
  return out;
}

export function findKeyMomentsParameters(assetId: string, terms: readonly string[]) {
  return {
    asset_id: assetId,
    max_moments: 1,
    use_shots: true,
    target_duration: { min: 6, max: 20 },
    output_steering: {
      selection_strategy: 'story_beats',
      title_style: 'punchy',
      audience: 'NBA fans catching up on a live game',
      ...(terms.length > 0 ? { brand_terms: [...terms] } : {}),
      rubric_priorities: ['emotional_intensity', 'clarity_in_isolation'],
    },
  };
}

export const TERMINAL_STATES: readonly CandidateState[] = ['rejected', 'published', 'published_fallback'];

export function sortMoments(moments: readonly Moment[]): Moment[] {
  return [...moments].sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));
}
