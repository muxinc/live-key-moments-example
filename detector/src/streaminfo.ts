import type { StreamInfo } from '../../shared/messages.ts';

export class StreamInfoError extends Error {}

function obj(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new StreamInfoError(`${what} must be an object`);
  return value as Record<string, unknown>;
}

function num(o: Record<string, unknown>, key: string, positive = true): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || (positive && v <= 0)) throw new StreamInfoError(`${key} must be a positive number`);
  return v;
}

export function parseStreamInfo(value: unknown): StreamInfo {
  const o = obj(value, 'StreamInfo');
  if (o.schema !== 1) throw new StreamInfoError(`unsupported StreamInfo schema ${String(o.schema)}`);
  if (typeof o.gameId !== 'string' || typeof o.relayStartedAt !== 'string') throw new StreamInfoError('gameId and relayStartedAt must be strings');
  const stills = obj(o.stills, 'stills');
  const audio = obj(o.audio, 'audio');
  if (audio.codec !== 'mp4a.40.2') throw new StreamInfoError(`unsupported audio codec ${String(audio.codec)}`);
  if (typeof audio.audioSpecificConfig !== 'string' || audio.audioSpecificConfig === '') throw new StreamInfoError('audioSpecificConfig must be a string');
  return {
    schema: 1,
    gameId: o.gameId,
    relayStartedAt: o.relayStartedAt,
    timeOriginUs: num(o, 'timeOriginUs', false),
    stills: { perSecond: num(stills, 'perSecond'), width: num(stills, 'width'), height: num(stills, 'height') },
    audio: { codec: 'mp4a.40.2', sampleRate: num(audio, 'sampleRate'), channels: num(audio, 'channels'), audioSpecificConfig: audio.audioSpecificConfig },
  };
}
