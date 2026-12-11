// Pushes scripts/test-source.sh to a game's ingest without printing the stream key.
//   node backend/check/push-source.ts --game test-backend --seconds 120 [--backend URL]
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { config } from '../../shared/config.ts';
import type { IngestInfo } from '../../shared/messages.ts';

const { values } = parseArgs({
  options: {
    game: { type: 'string' },
    seconds: { type: 'string', default: '120' },
    backend: { type: 'string', default: `http://localhost:${config.testPorts.backend}` },
  },
});
if (!values.game) throw new Error('usage: push-source.ts --game GAME_ID [--seconds N]');
const res = await fetch(`${values.backend}/games/${values.game}/ingest`);
if (!res.ok) throw new Error(`ingest route returned ${res.status}`);
const { rtmpUrl, streamKey } = (await res.json()) as IngestInfo;
const script = fileURLToPath(new URL('../../scripts/test-source.sh', import.meta.url));
const child = spawn(script, [`${rtmpUrl}/${streamKey}`, values.seconds!], { stdio: ['ignore', 'ignore', 'pipe'] });
let partial = '';
const printLine = (line: string) => process.stderr.write(`${line.replaceAll(streamKey, '<key>')}\n`);
child.stderr.on('data', (chunk: Buffer) => {
  const lines = (partial + chunk.toString()).split('\n');
  partial = lines.pop() ?? '';
  lines.forEach(printLine);
});
child.stderr.on('end', () => partial && printLine(partial));
process.on('SIGTERM', () => child.kill('SIGINT'));
child.on('exit', (code) => process.exit(code ?? 1));
