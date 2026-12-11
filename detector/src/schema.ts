import { MOMENT_TYPES } from '../../backend/src/candidate.ts';
import type { DetectorCandidate, Importance, MomentType, Scoreboard } from '../../shared/messages.ts';

const nullable = (type: string) => ({ type: [type, 'null'] });

export const ANSWER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['moment', 'type', 'start', 'end', 'importance', 'summary', 'scoreboard', 'evidence'],
  properties: {
    moment: { type: 'boolean' },
    type: { anyOf: [{ type: 'string', enum: [...MOMENT_TYPES] }, { type: 'null' }] },
    start: nullable('number'),
    end: nullable('number'),
    importance: { anyOf: [{ type: 'integer', enum: [1, 2, 3, 4, 5] }, { type: 'null' }] },
    summary: nullable('string'),
    scoreboard: {
      anyOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['home', 'away', 'period', 'clock'],
          properties: { home: { type: 'integer' }, away: { type: 'integer' }, period: { type: 'integer' }, clock: { type: 'string' } },
        },
        { type: 'null' },
      ],
    },
    evidence: nullable('string'),
  },
} as const;

export type Answer = { moment: false; scoreboard: Scoreboard | null } | { moment: true; candidate: DetectorCandidate };

export class AnswerError extends Error {}

export function parseAnswer(raw: unknown, window: { first: number; last: number }): Answer {
  if (typeof raw !== 'object' || raw === null) throw new AnswerError('the answer is not an object');
  const o = raw as Record<string, unknown>;
  if (o.moment === false) return { moment: false, scoreboard: parseScoreboard(o.scoreboard) };
  if (o.moment !== true) throw new AnswerError('moment must be a boolean');
  if (typeof o.type !== 'string' || !(MOMENT_TYPES as readonly string[]).includes(o.type)) throw new AnswerError(`unknown type ${String(o.type)}`);
  const { start, end } = o;
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) throw new AnswerError('start and end must be numbers');
  if (end <= start) throw new AnswerError('end must be after start');
  if (start < window.first - 0.5 || end > window.last + 0.5) throw new AnswerError(`range ${start}-${end} is outside the frames sent (${window.first}-${window.last})`);
  if (!Number.isInteger(o.importance) || (o.importance as number) < 1 || (o.importance as number) > 5) throw new AnswerError('importance must be 1 to 5');
  if (typeof o.summary !== 'string' || o.summary.trim() === '') throw new AnswerError('summary is required');
  if (typeof o.evidence !== 'string') throw new AnswerError('evidence must be a string');
  return {
    moment: true,
    candidate: {
      moment: true,
      type: o.type as MomentType,
      start,
      end,
      importance: o.importance as Importance,
      summary: o.summary.trim(),
      scoreboard: parseScoreboard(o.scoreboard),
      evidence: o.evidence,
    },
  };
}

function parseScoreboard(value: unknown): Scoreboard | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  if (typeof s.home !== 'number' || typeof s.away !== 'number' || typeof s.period !== 'number' || typeof s.clock !== 'string') return null;
  return { home: s.home, away: s.away, period: s.period, clock: s.clock };
}
