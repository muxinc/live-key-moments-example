import { useEffect, useState } from 'react';
import { connectSupervisedSubscriber, readJSON } from '@caprid/relay';
import { createWebSocketTransport } from '@caprid/relay-websocket';
import { config, momentsPath, toNamespace } from '../../shared/config.ts';
import type { MomentsDocument } from '../../shared/messages.ts';
import { fetchAppToken } from './backend.ts';
import { newerDocument, parseMomentsDocument } from './moments.ts';

export type MomentsFeed = {
  document: MomentsDocument | null;
  received: number;
  status: string;
  error: string | null;
};

type Subscriber = Awaited<ReturnType<typeof connectSupervisedSubscriber>>;

const log = (message: string) => console.log(`[moments] ${new Date().toISOString()} ${message}`);

const describe = (err: unknown) => {
  const e = err as { code?: string; message?: string };
  return `${e?.code ?? ''} ${e?.message ?? String(err)}`.trim();
};

export function useMoments(backendUrl: string, gameId: string): MomentsFeed {
  const [feed, setFeed] = useState<MomentsFeed>({ document: null, received: 0, status: 'starting', error: null });

  useEffect(() => {
    let subscriber: Subscriber | undefined;
    let closed = false;
    const patch = (next: Partial<MomentsFeed>) => setFeed((f) => ({ ...f, ...next }));

    (async () => {
      try {
        subscriber = await connectSupervisedSubscriber({
          getToken: async () => (await fetchAppToken(backendUrl, gameId)).token,
          createTransport: createWebSocketTransport(),
          onStatus: (status, err) => {
            log(`status ${status}${err ? ` ${describe(err)}` : ''}`);
            patch({ status, ...(err ? { error: describe(err) } : {}) });
          },
        });
        if (closed) {
          subscriber.close();
          return;
        }
        subscriber.want(
          config.caprid.tracks.moments,
          { namespace: toNamespace(momentsPath(gameId)), track: config.caprid.tracks.moments, generations: true },
          {
            onSubscribed: (_info, target) => log(`subscribed ${target.namespace.join('/')}`),
            onRestarted: ({ reason, namespace }) => log(`restarted (${reason}) ${namespace.join('/')}`),
            onSwitched: ({ from, to }) => log(`switched ${from.namespace.join('/')} -> ${to.namespace.join('/')}`),
            onPublisherDone: () => log('publisher done'),
            onObject: (object) => {
              if (object.status !== 'normal') return;
              try {
                const incoming = parseMomentsDocument(readJSON(object));
                log(`document updatedAt ${incoming.updatedAt} groupId ${object.groupId} moments ${incoming.moments.length}`);
                setFeed((f) => ({ ...f, document: newerDocument(f.document, incoming), received: f.received + 1, error: null }));
              } catch (err) {
                patch({ error: `bad moments document: ${describe(err)}` });
              }
            },
            onError: (err) => patch({ error: describe(err) }),
          },
        );
      } catch (err) {
        patch({ error: describe(err) });
      }
    })();

    return () => {
      closed = true;
      subscriber?.close();
    };
  }, [backendUrl, gameId]);

  return feed;
}
