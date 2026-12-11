// Mux REST calls for the scripts. Run them through scripts/mux-env.sh so the token is set.
const { MUX_TOKEN_ID, MUX_TOKEN_SECRET } = process.env;
if (!MUX_TOKEN_ID || !MUX_TOKEN_SECRET) {
  console.error('MUX_TOKEN_ID and MUX_TOKEN_SECRET are not set. Run this through scripts/mux-env.sh.');
  process.exit(2);
}
const auth = 'Basic ' + Buffer.from(`${MUX_TOKEN_ID}:${MUX_TOKEN_SECRET}`).toString('base64');

export async function mux(method, path, body) {
  const res = await fetch(`https://api.mux.com${path}`, {
    method,
    headers: { authorization: auth, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} returned ${res.status}: ${JSON.stringify(json?.error ?? json)}`);
  return json?.data;
}

export async function listAll(path) {
  const out = [];
  for (let page = 1; ; page++) {
    const data = await mux('GET', `${path}?limit=100&page=${page}`);
    out.push(...data);
    if (data.length < 100) return out;
  }
}

export const isClip = (asset) => Boolean(asset.source_asset_id) || (asset.passthrough ?? '').includes(' candidate=');
