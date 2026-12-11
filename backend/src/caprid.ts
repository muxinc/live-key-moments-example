import { connectSupervisedPublisher } from '@caprid/relay/node';
import { createDocumentService, type DocumentService } from '@caprid/relay/media';
import { config, momentsPath, toNamespace } from '../../shared/config.ts';
import { mintCapridToken } from '../../shared/caprid-token.ts';
import type { MomentsDocument } from '../../shared/messages.ts';
import type { MomentsSink } from './engine.ts';

export type ClosableSink = MomentsSink & { close(): Promise<void> };

// Returns at once. The supervised publisher retries without limit, so it connects in the
// background, and the latest document is sent as soon as it has.
export function openMomentsSink(gameId: string, log: (message: string) => void): ClosableSink {
  const path = momentsPath(gameId);
  const encoder = new TextEncoder();
  const controller = new AbortController();
  let latest: Uint8Array | undefined;
  let service: DocumentService | undefined;
  let closePublisher: (() => Promise<void>) | undefined;

  const connected = connectSupervisedPublisher({
    namespace: toNamespace(path),
    getToken: async () => {
      const { token, expiresAt } = await mintCapridToken({ publish: [path] }, config.caprid.appTokenSeconds);
      return { token, expiresAt: new Date(expiresAt) };
    },
    onStatus: (status, error) => log(`caprid ${gameId} ${status}${error ? ` ${(error as { code?: string }).code ?? ''}` : ''}`),
  }).then((publisher) => {
    closePublisher = () => publisher.close();
    service = createDocumentService(publisher.registerTrack({ track: config.caprid.tracks.moments }), latest, { retryDelayMs: 500 });
    service.serve({ signal: controller.signal }).catch((err) => log(`caprid ${gameId} serve ended: ${String(err)}`));
    if (controller.signal.aborted) void closePublisher();
  });
  connected.catch((err) => log(`caprid ${gameId} could not connect: ${String(err)}`));

  return {
    publish(document: MomentsDocument) {
      latest = encoder.encode(JSON.stringify(document));
      service?.update(latest);
    },
    async close() {
      controller.abort();
      await connected.catch(() => {});
      await closePublisher?.();
    },
  };
}
