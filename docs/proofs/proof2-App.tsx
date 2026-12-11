import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { connectSupervisedSubscriber, readJSON } from '@caprid/relay';
import { createWebSocketTransport } from '@caprid/relay-websocket';
import { missingBeforePolyfills } from './polyfills';

type Ping = { seq: number; sentAt: number; from: string };

export default function App() {
  const [status, setStatus] = useState('starting');
  const [framing, setFraming] = useState<string | undefined>();
  const [last, setLast] = useState<{ ping: Ping; latencyMs: number } | undefined>();
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    console.log('PROOF2 missing before polyfills:', JSON.stringify(missingBeforePolyfills));
    let subscriber: Awaited<ReturnType<typeof connectSupervisedSubscriber>> | undefined;
    let closed = false;
    (async () => {
      try {
        subscriber = await connectSupervisedSubscriber({
          getToken: async () => (await (await fetch('http://localhost:8787/token')).json()).token,
          createTransport: createWebSocketTransport(),
          onStatus: (s, err) => {
            console.log('PROOF2 status', s, err ? `${(err as any).code} ${(err as any).message}` : '');
            setStatus(s);
            setFraming(subscriber?.framing);
            if (err) setError(`${(err as any).code}: ${(err as any).message}`);
          },
        });
        if (closed) { subscriber.close(); return; }
        setFraming(subscriber.framing);
        console.log('PROOF2 connected, framing', subscriber.framing);
        subscriber.want('ping', { namespace: ['proof2'], track: 'ping', generations: true }, {
          onObject: (object) => {
            if (object.status !== 'normal') return;
            const ping = readJSON(object) as Ping;
            const latencyMs = Date.now() - ping.sentAt;
            console.log('PROOF2 received', JSON.stringify(ping), `latency ${latencyMs} ms`);
            setLast({ ping, latencyMs });
            setCount((c) => c + 1);
          },
          onSubscribed: () => console.log('PROOF2 subscribed'),
          onError: (err) => {
            console.log('PROOF2 want error', (err as any).code, (err as any).message);
            setError(`${(err as any).code}: ${(err as any).message}`);
          },
        });
      } catch (err: any) {
        console.log('PROOF2 connect failed', err?.code, err?.message, err?.stack);
        setError(`${err?.code ?? ''} ${err?.message ?? String(err)}`);
      }
    })();
    return () => { closed = true; subscriber?.close(); };
  }, []);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>Caprid over WebSocket in React Native</Text>
      <Text>status: {status}</Text>
      <Text>framing: {framing ?? '-'}</Text>
      <Text>received: {count}</Text>
      <Text>last: {last ? `seq ${last.ping.seq} from ${last.ping.from}, ${last.latencyMs} ms` : '-'}</Text>
      <Text>missing before polyfills: {missingBeforePolyfills.join(', ') || 'none'}</Text>
      {error ? <Text style={styles.error}>error: {error}</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { paddingTop: 80, paddingHorizontal: 20, gap: 8 },
  title: { fontSize: 18, fontWeight: '600' },
  error: { color: 'crimson' },
});
