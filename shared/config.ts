export const config = {
  passthroughPrefix: 'live-key-moments',
  caprid: {
    accountApi: 'https://app.caprid.com',
    // The Caprid namespace and signing key are yours, so they come from the
    // environment: CAPRID_NAMESPACE and CAPRID_KEY_ID. See shared/caprid-token.ts.
    root: 'live-key-moments',
    tracks: {
      stream: 'stream',
      stills: 'stills',
      audio: 'audio',
      video: 'video',
      catalog: 'catalog',
      moments: 'moments',
    },
    appTokenSeconds: 600,
  },
  ports: { relayRtmp: 1935, backend: 4100, metro: 8081 },
  testPorts: { relayRtmp: 1936, backend: 4110, metro: 8082, appMockBackend: 4120 },
  testGames: { relay: 'test-relay', detector: 'test-detector', backend: 'test-backend', app: 'test-app' },
  stills: { perSecond: 1, width: 640, height: 360 },
} as const;

export const GAME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

export function feedPath(gameId: string): string {
  return `games/${gameId}/feed`;
}

export function momentsPath(gameId: string): string {
  return `games/${gameId}/moments`;
}

export function toNamespace(path: string): string[] {
  return path.split('/');
}

export function gamePassthrough(gameId: string): string {
  return `${config.passthroughPrefix} game=${gameId}`;
}

export function clipPassthrough(gameId: string, candidateId: string): string {
  return `${gamePassthrough(gameId)} candidate=${candidateId}`;
}

export function isOurs(passthrough: string | null | undefined): boolean {
  return (passthrough ?? '').startsWith(config.passthroughPrefix);
}

export function isGame(passthrough: string | null | undefined, gameId: string): boolean {
  return isOurs(passthrough) && (passthrough ?? '').split(' ').includes(`game=${gameId}`);
}
