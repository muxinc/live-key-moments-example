// Expo inlines only literal `process.env.EXPO_PUBLIC_*` reads, so each is spelled out.
function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is not set. Set it in the shell that starts Metro.`);
  return value;
}

export const backendUrl = required('EXPO_PUBLIC_BACKEND_URL', process.env.EXPO_PUBLIC_BACKEND_URL).replace(/\/$/, '');
export const gameId = required('EXPO_PUBLIC_GAME_ID', process.env.EXPO_PUBLIC_GAME_ID);
export const debugCommands = process.env.EXPO_PUBLIC_DEBUG_COMMANDS === '1';
