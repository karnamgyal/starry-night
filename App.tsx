// App.tsx — the composite: camera underneath, stars on top, HUD at the edges.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { SafeAreaView } from 'react-native';

import { useSky } from './src/astro/useSky';
import { useAttitude } from './src/ar/useAttitude';
import { SkyView } from './src/render/SkyView';
import {
  BortleBadge,
  FeaturedStar,
  PointPrompt,
  RevealToggle,
  StarCounter,
  VoiceChip,
  type VoiceChipState,
} from './src/ui/Hud';
import {
  AGENT_ID,
  agentSdkAvailable,
  StarryVoiceProvider,
  useStarNarration,
  type SkyContext,
} from './src/voice/VoiceLayer';
import { createFallbackNarrator } from './src/voice/fallbackSpeech';
import { describeStar } from './src/voice/agentFacts';

/** How long the reveal takes. Slow enough to read as a bloom, not a jump cut. */
const BLOOM_MS = 1500;

function SkyScreen() {
  const [camPerm, requestCam] = useCameraPermissions();
  const sky = useSky();
  const attitude = useAttitude(0.15);

  const [revealed, setRevealed] = useState(false);
  const [blooming, setBlooming] = useState(false);
  // The limiting magnitude actually being rendered. Animating this is the whole
  // effect: faint stars cross the threshold and fade in, bright ones never move.
  const [renderLimit, setRenderLimit] = useState(sky.conditions.limitingMagnitude);
  const [aimedUp, setAimedUp] = useState(false);

  const cityLimit = sky.conditions.limitingMagnitude;
  const darkLimit = sky.pristine.limitingMagnitude;

  // Keep the rendered limit in step with the city reading while not revealed.
  useEffect(() => {
    if (!revealed && !blooming) setRenderLimit(cityLimit);
  }, [cityLimit, revealed, blooming]);

  const animateLimit = useCallback((from: number, to: number) => {
    setBlooming(true);
    const start = Date.now();
    const tick = () => {
      const t = Math.min(1, (Date.now() - start) / BLOOM_MS);
      // Ease-out: most of the reveal happens early, then it settles.
      const eased = 1 - Math.pow(1 - t, 3);
      setRenderLimit(from + (to - from) * eased);
      if (t < 1) requestAnimationFrame(tick);
      else setBlooming(false);
    };
    tick();
  }, []);

  const onToggle = useCallback(() => {
    const next = !revealed;
    setRevealed(next);
    animateLimit(next ? cityLimit : darkLimit, next ? darkLimit : cityLimit);
  }, [revealed, cityLimit, darkLimit, animateLimit]);

  // --- Altitude gate. Sampled at 4 Hz; this drives a hint, not the render. ----
  useEffect(() => {
    const id = setInterval(() => {
      setAimedUp(attitude.readAltAz().altitude > 3);
    }, 250);
    return () => clearInterval(id);
  }, [attitude]);

  const skyContext: SkyContext | null = useMemo(
    () =>
      sky.ready
        ? {
            sky: sky.sky,
            conditions: sky.conditions,
            pristine: sky.pristine,
            boresight: attitude.boresight,
            limitingMagnitude: renderLimit,
          }
        : null,
    [sky.ready, sky.sky, sky.conditions, sky.pristine, attitude.boresight, renderLimit]
  );

  const voice = useStarNarration(skyContext);

  // --- Fallback narration when no agent is configured. -----------------------
  // Same fact sheets, device TTS instead of a conversation. Honest degradation.
  const narrator = useRef(createFallbackNarrator());
  // Fall back whenever the real agent cannot run: no agent id configured, or the
  // SDK's native module is absent (Expo Go). Same catalog facts, device TTS.
  const usingFallback = !AGENT_ID || !agentSdkAvailable;
  useEffect(() => {
    if (!usingFallback || !skyContext) return;
    const id = setInterval(() => {
      const d = attitude.boresight.current;
      const hit = skyContext.sky.nearestTo(
        { x: d.x, y: d.y, z: d.z },
        { maxAngleDeg: 6, limitingMag: renderLimit }
      );
      if (hit) {
        narrator.current.say(
          describeStar(hit.index, skyContext.sky, skyContext.conditions, skyContext.pristine)
        );
      }
    }, 1200);
    return () => clearInterval(id);
  }, [usingFallback, skyContext, attitude.boresight, renderLimit]);

  const counts = useMemo(() => {
    if (!sky.ready) return { visible: 0, hidden: 0 };
    const visible = sky.sky.countVisible(renderLimit, 0);
    const dark = sky.sky.countVisible(darkLimit, 0);
    return { visible, hidden: Math.max(0, dark - visible) };
  }, [sky.ready, sky.sky, renderLimit, darkLimit, sky.revision]);

  const chipState: VoiceChipState = usingFallback
    ? 'fallback'
    : voice.status === 'connected'
    ? voice.isSpeaking
      ? 'speaking'
      : 'listening'
    : voice.status === 'connecting'
    ? 'connecting'
    : voice.status === 'error'
    ? 'error'
    : 'off';

  const onVoicePress = useCallback(() => {
    if (usingFallback) return;
    if (voice.status === 'connected') voice.stop();
    else voice.start().catch(() => {});
  }, [usingFallback, voice]);

  if (!camPerm) {
    return <Splash message="Starting up…" />;
  }
  if (!camPerm.granted) {
    return (
      <Splash
        message="Starry Night needs the camera to put the sky over the real world."
        action={{ label: 'Grant camera access', onPress: requestCam }}
      />
    );
  }

  return (
    <View style={styles.root}>
      <CameraView style={StyleSheet.absoluteFill} facing="back" />

      {sky.ready && (
        <SkyView
          sky={sky.sky}
          limitingMagnitude={renderLimit}
          quaternion={attitude.quaternion}
          revision={sky.revision}
        />
      )}

      <PointPrompt visible={sky.ready && !aimedUp} />

      <SafeAreaView style={styles.hud} pointerEvents="box-none">
        <View style={styles.topRow} pointerEvents="box-none">
          <BortleBadge conditions={sky.conditions} estimated={sky.reading.source !== 'viirs'} />
          <VoiceChip state={chipState} onPress={onVoicePress} />
        </View>

        <View style={styles.middle} pointerEvents="none">
          <FeaturedStar
            label={voice.featured?.label ?? null}
            hidden={voice.featured?.hiddenByLightPollution ?? false}
          />
        </View>

        <View style={styles.bottom} pointerEvents="box-none">
          <StarCounter visible={counts.visible} hidden={counts.hidden} />
          <RevealToggle revealed={revealed} onToggle={onToggle} busy={blooming} />
          {!sky.usingRealLocation && (
            <Text style={styles.note}>Using a default location — grant location for your real sky</Text>
          )}
          {voice.error && <Text style={styles.error}>{voice.error}</Text>}
        </View>
      </SafeAreaView>

      <StatusBar style="light" />
    </View>
  );
}

function Splash({
  message,
  action,
}: {
  message: string;
  action?: { label: string; onPress: () => void };
}) {
  return (
    <View style={styles.splash}>
      <Text style={styles.splashTitle}>STARRY NIGHT</Text>
      <Text style={styles.splashText}>{message}</Text>
      {action ? (
        <Text style={styles.splashAction} onPress={action.onPress}>
          {action.label}
        </Text>
      ) : (
        <ActivityIndicator color="#35e0ff" style={{ marginTop: 16 }} />
      )}
      <StatusBar style="light" />
    </View>
  );
}

export default function App() {
  return (
    <StarryVoiceProvider>
      <SkyScreen />
    </StarryVoiceProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  hud: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'space-between',
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  middle: { alignItems: 'center' },
  bottom: { alignItems: 'center', gap: 12, paddingBottom: 26, paddingHorizontal: 20 },
  note: { color: '#7f92a8', fontSize: 11, textAlign: 'center' },
  error: { color: '#ff4d6d', fontSize: 11, textAlign: 'center' },

  splash: { flex: 1, backgroundColor: '#04070d', alignItems: 'center', justifyContent: 'center', padding: 32 },
  splashTitle: { color: '#35e0ff', fontSize: 16, letterSpacing: 6, marginBottom: 14 },
  splashText: { color: '#a9bed4', fontSize: 14, textAlign: 'center', lineHeight: 21 },
  splashAction: {
    color: '#35e0ff',
    fontSize: 13,
    letterSpacing: 2,
    marginTop: 22,
    borderColor: 'rgba(53,224,255,0.45)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 22,
    overflow: 'hidden',
  },
});
