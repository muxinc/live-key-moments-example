import type { Importance, Moment, MomentsDocument, PlayerKeyMoment } from '../../shared/messages.ts';

function fail(path: string, expected: string, got: unknown): never {
  throw new Error(`MomentsDocument.${path}: expected ${expected}, got ${JSON.stringify(got)}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(record: Record<string, unknown>, key: string, path: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : fail(`${path}${key}`, 'a string', value);
}

function seconds(record: Record<string, unknown>, key: string, path: string): number {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : fail(`${path}${key}`, 'a finite number of seconds', value);
}

function parseMoment(value: unknown, index: number): Moment {
  const path = `moments[${index}].`;
  if (!isRecord(value)) return fail(`moments[${index}]`, 'an object', value);
  const importance = value.importance;
  if (!Number.isInteger(importance) || (importance as number) < 1 || (importance as number) > 5) {
    fail(`${path}importance`, 'an integer from 1 to 5', importance);
  }
  const source = value.source;
  if (source !== 'robots' && source !== 'detector') fail(`${path}source`, '"robots" or "detector"', source);
  const detected = value.detected;
  if (!isRecord(detected)) return fail(`${path}detected`, 'an object', detected);
  const startTime = seconds(value, 'startTime', path);
  const endTime = seconds(value, 'endTime', path);
  if (endTime < startTime) fail(`${path}endTime`, `a time at or after startTime ${startTime}`, endTime);
  return {
    id: str(value, 'id', path),
    type: str(value, 'type', path) as Moment['type'],
    importance: importance as Importance,
    title: str(value, 'title', path),
    summary: str(value, 'summary', path),
    startTime,
    endTime,
    source,
    detected: { start: seconds(detected, 'start', `${path}detected.`), end: seconds(detected, 'end', `${path}detected.`) },
  };
}

export function parseMomentsDocument(value: unknown): MomentsDocument {
  if (!isRecord(value)) return fail('', 'an object', value);
  if (value.schema !== 1) fail('schema', '1', value.schema);
  if (!Array.isArray(value.moments)) return fail('moments', 'an array', value.moments);
  return {
    schema: 1,
    gameId: str(value, 'gameId', ''),
    updatedAt: str(value, 'updatedAt', ''),
    moments: value.moments.map(parseMoment),
  };
}

// A reconnect can deliver an older document after a newer one.
export function newerDocument(current: MomentsDocument | null, incoming: MomentsDocument): MomentsDocument {
  return current && Date.parse(current.updatedAt) > Date.parse(incoming.updatedAt) ? current : incoming;
}

export function advanceHighWater(highWater: number, currentTime: number): number {
  return Number.isFinite(currentTime) && currentTime > highWater ? currentTime : highWater;
}

export function revealedMoments(moments: readonly Moment[], highWater: number): Moment[] {
  return moments.filter((m) => m.endTime <= highWater).sort((a, b) => a.startTime - b.startTime);
}

export function toPlayerKeyMoment(m: Moment): PlayerKeyMoment {
  return { startTime: m.startTime, endTime: m.endTime, title: m.title, description: m.summary, score: m.importance / 5 };
}
