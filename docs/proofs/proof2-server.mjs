import { createServer } from 'node:http';
import { connectSupervisedPublisher } from '@caprid/relay/node';

// Your Caprid namespace, and the ID of a signing key scoped to <namespace>/live-key-moments.
const NAMESPACE = process.env.CAPRID_NAMESPACE;
const KID = process.env.CAPRID_KEY_ID;
if (!NAMESPACE || !KID) throw new Error('Set CAPRID_NAMESPACE and CAPRID_KEY_ID.');
const ROOT_PATH = 'live-key-moments';
const PORT = 8787;

async function mint(grants, expiresIn) {
  const res = await fetch(`https://app.caprid.com/v1/namespaces/${NAMESPACE}/tokens`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.CAPRID_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ kid: KID, path: ROOT_PATH, expires_in: expiresIn, ...grants }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`mint ${res.status} ${JSON.stringify(body)}`);
  return body.token;
}

createServer(async (req, res) => {
  if (req.url !== '/token') { res.writeHead(404).end(); return; }
  try {
    const token = await mint({ publish: [], subscribe: ['proof2'] }, 600);
    console.log('server: minted a subscribe-only token for the app');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ token }));
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
}).listen(PORT, () => console.log(`server: token endpoint on http://localhost:${PORT}/token`));

const publisher = await connectSupervisedPublisher({
  namespace: ['proof2'],
  getToken: () => mint({ publish: ['proof2'], subscribe: [] }, 600),
  onStatus: (status, error) => console.log('publisher:', status, error?.code ?? ''),
});
const ping = publisher.registerTrack({ track: 'ping' });

let seq = 0;
for (;;) {
  seq += 1;
  const message = { seq, sentAt: Date.now(), from: 'node' };
  try {
    await ping.writeJSON(message);
    console.log('published', JSON.stringify(message));
  } catch (err) {
    console.log('write', seq, err?.code ?? String(err), err?.phase ?? '');
  }
  await new Promise((r) => setTimeout(r, 1000));
}
