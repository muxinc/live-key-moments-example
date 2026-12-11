import { useEffect, useRef } from 'react';

export type DebugCommand = { id: number; seekTo?: number; pause?: boolean };

// Lets a script drive the simulator, which cannot be tapped: app/check/mock-backend.ts,
// or any server that answers the same debug route.
export function useDebugCommands(enabled: boolean, backendUrl: string, run: (command: DebugCommand) => void) {
  const lastId = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${backendUrl}/debug/command`);
        const command = (await res.json()) as DebugCommand;
        if (command.id > lastId.current) {
          lastId.current = command.id;
          run(command);
        }
      } catch {
        // the mock backend may not be up yet
      }
    }, 500);
    return () => clearInterval(timer);
  }, [enabled, backendUrl, run]);
}
