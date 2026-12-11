import { parseArgs } from 'node:util';
import { config } from '../../shared/config.ts';
import { App } from './app.ts';
import { openMomentsSink } from './caprid.ts';
import { createMux } from './mux.ts';
import { stateDirFor } from './paths.ts';
import { createFileStore } from './store.ts';

const { values } = parseArgs({
  options: { port: { type: 'string', default: String(config.ports.backend) }, 'state-dir': { type: 'string' } },
});
const port = Number(values.port);
if (!Number.isInteger(port)) throw new Error(`invalid --port ${values.port}`);

const { MUX_TOKEN_ID, MUX_TOKEN_SECRET } = process.env;
if (!MUX_TOKEN_ID || !MUX_TOKEN_SECRET) throw new Error('MUX_TOKEN_ID and MUX_TOKEN_SECRET are not set. Run through scripts/mux-env.sh.');

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);
const app = new App({
  mux: createMux(MUX_TOKEN_ID, MUX_TOKEN_SECRET),
  store: createFileStore(stateDirFor(port, values['state-dir'])),
  openSink: (gameId) => openMomentsSink(gameId, log),
  log,
});

const server = app.server().listen(port, () => log(`backend listening on http://localhost:${port}`));
app.restore();

let ticking = false;
const timer = setInterval(() => {
  if (ticking) return;
  ticking = true;
  app.tickAll().catch((err) => log(`tick failed: ${String(err)}`)).finally(() => (ticking = false));
}, 3000);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    server.close();
    app.close().finally(() => process.exit(0));
  });
}
