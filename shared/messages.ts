export type GameId = string;

export type StreamInfo = {
  schema: 1;
  gameId: GameId;
  relayStartedAt: string;
  timeOriginUs: number;
  stills: { perSecond: number; width: number; height: number };
  audio: {
    codec: 'mp4a.40.2';
    sampleRate: number;
    channels: number;
    audioSpecificConfig: string;
  };
};

export type StillHeader = { t: number; seq: number; width: number; height: number };

export type MomentType =
  | 'three_pointer'
  | 'dunk'
  | 'alley_oop'
  | 'and_one'
  | 'block'
  | 'steal'
  | 'lead_change'
  | 'clutch_basket'
  | 'buzzer_beater'
  | 'foul_or_altercation'
  | 'injury'
  | 'run'
  | 'other';

export type Importance = 1 | 2 | 3 | 4 | 5;

export type Scoreboard = { home: number; away: number; period: number; clock: string };

export type DetectorCandidate = {
  moment: true;
  type: MomentType;
  start: number;
  end: number;
  importance: Importance;
  summary: string;
  scoreboard: Scoreboard | null;
  evidence: string;
};

export type CandidateState =
  | 'rejected'
  | 'waiting_for_media'
  | 'clipping'
  | 'robots_running'
  | 'published'
  | 'published_fallback';

export type CandidateAccepted = { candidateId: string; state: CandidateState };

export type Moment = {
  id: string;
  type: MomentType;
  importance: Importance;
  title: string;
  summary: string;
  startTime: number;
  endTime: number;
  source: 'robots' | 'detector';
  detected: { start: number; end: number };
};

export type MomentsDocument = {
  schema: 1;
  gameId: GameId;
  updatedAt: string;
  moments: Moment[];
};

export type CreateGameRequest = {
  gameId: GameId;
  home: string;
  away: string;
  players?: string[];
};

export type Game = {
  gameId: GameId;
  home: string;
  away: string;
  players: string[];
  liveStreamId: string;
  status: 'idle' | 'active' | 'disabled';
  activeAssetId: string | null;
  activeAssetDuration: number | null;
  dvrPlaybackId: string | null;
  startedAt: string | null;
};

export type IngestInfo = { rtmpUrl: string; streamKey: string };

export type AppToken = { token: string; expiresAt: string };

export type PlayerKeyMoment = {
  startTime: number;
  endTime: number;
  title: string;
  description?: string;
  score?: number;
};
