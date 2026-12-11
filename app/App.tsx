import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { MuxVideoView, useMuxVideoPlayer } from '@mux/mux-react-native-player';
import { StatusBar } from 'expo-status-bar';
import { fetchGame, isPlaylistReady, type PlayableGame } from './src/backend.ts';
import { backendUrl, debugCommands, gameId } from './src/env.ts';
import { advanceHighWater, revealedMoments, toPlayerKeyMoment } from './src/moments.ts';
import { mergeTimes, timelineWindow, type PlayerTick } from './src/playerTimes.ts';
import { useDebugCommands, type DebugCommand } from './src/useDebugCommands.ts';
import { useMoments } from './src/useMoments.ts';

export default function App() {
  const [game, setGame] = useState<PlayableGame | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const found = await fetchGame(backendUrl, gameId);
        const ready = found.dvrPlaybackId ? await isPlaylistReady(found.dvrPlaybackId) : false;
        if (stopped) return;
        if (ready) {
          setGame(found);
          return;
        }
        setError(
          found.dvrPlaybackId
            ? 'the stream playlist is not available yet. Waiting for Mux to publish it.'
            : 'the game has no active asset yet. Waiting for the stream to go live.',
        );
      } catch (err) {
        if (stopped) return;
        setError(String(err));
      }
      retry = setTimeout(load, 3000);
    };
    load();
    return () => {
      stopped = true;
      clearTimeout(retry);
    };
  }, []);

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      {game ? (
        <GameScreen game={game} playbackId={game.dvrPlaybackId as string} />
      ) : (
        <View style={styles.waiting}>
          <ActivityIndicator color="#fff" />
          <Text style={styles.text}>{error ?? 'loading the game'}</Text>
        </View>
      )}
    </View>
  );
}

function GameScreen({ game, playbackId }: { game: PlayableGame; playbackId: string }) {
  const player = useMuxVideoPlayer({ playbackId });
  const feed = useMoments(backendUrl, gameId);
  const [times, setTimes] = useState<PlayerTick>({ currentTime: 0, duration: 0 });
  const [highWater, setHighWater] = useState(0);

  const observe = useCallback((next: PlayerTick) => {
    setTimes((t) => mergeTimes(t, next));
    setHighWater((h) => advanceHighWater(h, next.currentTime));
  }, []);

  const seekTo = useCallback((time: number) => void player.seekTo(time), [player]);
  const runDebugCommand = useCallback(
    (command: DebugCommand) => {
      if (typeof command.seekTo === 'number') seekTo(command.seekTo);
      if (command.pause === true) void player.pause();
      if (command.pause === false) void player.play();
    },
    [player, seekTo],
  );
  useDebugCommands(debugCommands, backendUrl, runDebugCommand);

  const revealed = useMemo(() => revealedMoments(feed.document?.moments ?? [], highWater), [feed.document, highWater]);
  const keyMoments = useMemo(() => revealed.map(toPlayerKeyMoment), [revealed]);
  const window = timelineWindow(times);

  return (
    <View>
      <MuxVideoView
        player={player}
        controls="custom"
        contentFit="contain"
        timeUpdateEventInterval={0.25}
        robots={{ assetId: game.activeAssetId ?? undefined, keyMoments }}
        onStatusChange={observe}
        onTimeUpdate={observe}
        style={styles.video}
      />
      <Text style={styles.debug} testID="debug-line">
        {`currentTime ${times.currentTime.toFixed(1)}  highWater ${highWater.toFixed(1)}  moments ${feed.document?.moments.length ?? 0} (received ${feed.received}, shown ${keyMoments.length})  ${feed.status}\nisLive ${String(times.isLive)}  window ${window.start.toFixed(1)}..${window.end.toFixed(1)}`}
      </Text>
      {feed.error ? <Text style={styles.error}>{feed.error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000', paddingTop: 60 },
  waiting: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  text: { color: '#fff' },
  video: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000' },
  debug: { color: '#9f9', fontFamily: 'Menlo', fontSize: 11, padding: 8 },
  error: { color: '#f66', fontSize: 11, paddingHorizontal: 8 },
});
