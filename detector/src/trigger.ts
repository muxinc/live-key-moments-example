export type LoudnessSample = { t: number; rms: number };

export type TriggerOptions = {
  baselineSeconds: number;
  ratio: number;
  floor: number;
  holdSeconds: number;
  cooldownSeconds: number;
};

export const defaultTriggerOptions: TriggerOptions = {
  baselineSeconds: 60,
  ratio: 3,
  floor: 0.05,
  holdSeconds: 1,
  cooldownSeconds: 10,
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export type LoudnessTrigger = { push(sample: LoudnessSample): number | null };

// Fires with the time the loud stretch began once the level has stayed above
// max(floor, ratio * the median of the last baselineSeconds) for holdSeconds.
export function createLoudnessTrigger(options: TriggerOptions = defaultTriggerOptions): LoudnessTrigger {
  const history: LoudnessSample[] = [];
  let loudSince: number | null = null;
  let lastFired = -Infinity;
  return {
    push(sample) {
      const threshold = Math.max(options.floor, options.ratio * median(history.map((s) => s.rms)));
      const loud = sample.rms > threshold;
      if (!loud) {
        history.push(sample);
        while (history.length > 0 && sample.t - history[0]!.t > options.baselineSeconds) history.shift();
        loudSince = null;
        return null;
      }
      loudSince ??= sample.t;
      if (sample.t - loudSince >= options.holdSeconds && sample.t - lastFired >= options.cooldownSeconds) {
        lastFired = sample.t;
        return loudSince;
      }
      return null;
    },
  };
}

export type Pending = { triggeredAt: number };

// A call runs once the stills reach `settleSeconds` past the trigger, so the
// frames after the play are in the window, and never more often than the cooldown.
export function dueCall(pending: Pending | null, latestStillT: number, lastCallT: number, settleSeconds: number, cooldownSeconds: number): boolean {
  if (!pending) return false;
  return latestStillT >= pending.triggeredAt + settleSeconds && latestStillT - lastCallT >= cooldownSeconds;
}

export function windowEnd(latestStillT: number, triggeredAt: number, settleSeconds: number, marginSeconds: number): number {
  return Math.min(latestStillT, triggeredAt + settleSeconds + marginSeconds);
}
