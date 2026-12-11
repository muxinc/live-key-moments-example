import type { DetectorCandidate, Moment } from '../../shared/messages.ts';
import type { Reported } from './prompt.ts';

const MATCH_TOLERANCE_SECONDS = 0.05;
const KEEP = 8;

// What the model is told was already reported. A posted candidate stays here until the backend's
// document holds a moment whose `detected` range is that candidate, so a play still in the
// backend's queue is not reported again when its replay comes up.
export class ReportedList {
  private readonly posted: (Reported & { start: number; end: number })[] = [];
  private finished: Moment[] = [];

  post(candidate: Pick<DetectorCandidate, 'type' | 'start' | 'end'>): void {
    this.posted.push({ type: candidate.type, startTime: candidate.start, endTime: candidate.end, start: candidate.start, end: candidate.end });
  }

  sync(moments: readonly Moment[]): void {
    this.finished = [...moments];
    for (let i = this.posted.length - 1; i >= 0; i--) {
      const p = this.posted[i]!;
      if (moments.some((m) => Math.abs(m.detected.start - p.start) <= MATCH_TOLERANCE_SECONDS && Math.abs(m.detected.end - p.end) <= MATCH_TOLERANCE_SECONDS)) {
        this.posted.splice(i, 1);
      }
    }
  }

  list(): Reported[] {
    const all: Reported[] = [
      ...this.finished.map((m) => ({ type: m.type, startTime: m.startTime, endTime: m.endTime })),
      ...this.posted.map((p) => ({ type: p.type, startTime: p.startTime, endTime: p.endTime })),
    ];
    return all.sort((a, b) => a.startTime - b.startTime).slice(-KEEP);
  }
}
