import { config } from './config.ts';

export type CapridGrants = { publish?: string[]; subscribe?: string[] };

export async function mintCapridToken(
  grants: CapridGrants,
  expiresInSeconds: number,
): Promise<{ token: string; expiresAt: string }> {
  const apiKey = process.env.CAPRID_API_KEY;
  if (!apiKey) throw new Error('CAPRID_API_KEY is not set. Run the program through scripts/keychain-env.sh.');
  const namespace = process.env.CAPRID_NAMESPACE;
  const kid = process.env.CAPRID_KEY_ID;
  if (!namespace || !kid) {
    throw new Error('CAPRID_NAMESPACE and CAPRID_KEY_ID are not set. Export your Caprid namespace and the ID of a signing key scoped to <namespace>/live-key-moments.');
  }
  const { accountApi, root } = config.caprid;
  const res = await fetch(`${accountApi}/v1/namespaces/${namespace}/tokens`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      kid,
      path: root,
      expires_in: expiresInSeconds,
      publish: grants.publish ?? [],
      subscribe: grants.subscribe ?? [],
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { token?: string; error?: unknown };
  if (!res.ok || !body.token) {
    throw new Error(`Caprid token mint failed with ${res.status}: ${JSON.stringify(body.error ?? body)}`);
  }
  return { token: body.token, expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString() };
}
