export type TimeWindow = { start: number; end: number };

export type PlayerTimes = {
  duration: number;
  isLive?: boolean;
  seekableStart?: number;
  seekableEnd?: number;
};

// The window the player's own timeline maps: the seekable window on live, 0..duration otherwise.
export function timelineWindow(p: PlayerTimes): TimeWindow {
  const live = p.isLive === true && Number.isFinite(p.seekableStart) && Number.isFinite(p.seekableEnd);
  if (live) return { start: p.seekableStart as number, end: p.seekableEnd as number };
  return { start: 0, end: Number.isFinite(p.duration) ? p.duration : 0 };
}

export type PlayerTick = PlayerTimes & { currentTime: number };

// A time update can leave out the live fields; one it leaves out keeps its last known value.
export function mergeTimes(prev: PlayerTick, next: PlayerTick): PlayerTick {
  return {
    currentTime: next.currentTime,
    duration: next.duration,
    isLive: next.isLive ?? prev.isLive,
    seekableStart: next.seekableStart ?? prev.seekableStart,
    seekableEnd: next.seekableEnd ?? prev.seekableEnd,
  };
}
