import { fileURLToPath } from 'node:url';

export function stateDirFor(port: number, override?: string): string {
  return override ?? fileURLToPath(new URL(`../state/${port}/`, import.meta.url));
}
