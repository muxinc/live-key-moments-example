import type { Game } from '../../shared/messages.ts';

/**
 * Where a session starts on the active asset's timeline. After a reconnect Mux appends the source right after the
 * last frame it recorded, which the relay knows to the frame if it sent that frame. Mux's own duration comes from its
 * ingest clock (it read 122.033 s for an asset whose playlist put the reconnect at 120.000 s), so it is used only when
 * the relay restarted and has no count. No active asset means Mux starts a new one at 0.
 */
export function sessionStart(game: Pick<Game, 'activeAssetDuration'> | undefined, sentSeconds: number | undefined): number {
  if (!game) return sentSeconds ?? 0;
  if (game.activeAssetDuration === null) return 0;
  return sentSeconds ?? game.activeAssetDuration;
}

/** The end of a session's last video frame: its highest `t` plus one frame, read from the gaps between the last few. */
export function createVideoEnd() {
  const latest: number[] = [];
  return {
    add(t: number) {
      latest.push(t);
      latest.sort((a, b) => a - b);
      if (latest.length > 8) latest.shift();
    },
    seconds(): number | undefined {
      if (latest.length === 0) return undefined;
      const gaps = latest.slice(1).map((t, i) => t - latest[i]).filter((gap) => gap > 0);
      return Math.round((latest.at(-1)! + (gaps.length ? Math.min(...gaps) : 0)) * 1000) / 1000;
    },
  };
}

/**
 * The clock of one ffmpeg output pipe in one session. Each pipe anchors on its own first video frame, because
 * ffmpeg's muxers shift timestamps differently (the FLV muxer lifts negative B-frame DTS), while every pipe's first
 * video frame is the same IDR frame that Mux records as the session's start.
 */
export function createPipeClock(startSeconds: number) {
  let anchorMs: number | undefined;
  const seconds = (ptsMs: number) => Math.round(startSeconds * 1000 + ptsMs - (anchorMs ?? ptsMs)) / 1000;
  return {
    video(ptsMs: number): number {
      anchorMs ??= ptsMs;
      return seconds(ptsMs);
    },
    /** Undefined for audio before the pipe's first video frame, which has no place on the asset. */
    audio(ptsMs: number): number | undefined {
      if (anchorMs === undefined || ptsMs < anchorMs) return undefined;
      return seconds(ptsMs);
    },
  };
}

export type PipeClock = ReturnType<typeof createPipeClock>;

/** A still's sequence number follows its time, so it survives relay restarts and reconnects. */
export function stillSeq(t: number, perSecond: number): number {
  return Math.round(t * perSecond);
}
