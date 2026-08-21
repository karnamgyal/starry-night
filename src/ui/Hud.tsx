// Hud.tsx — the overlay. Edge-based, so the sky stays the subject.
//
// Layout idiom borrowed from the reference project: state lives in a compact
// corner chip rather than a centre-stage widget, because anything in the middle
// of the screen competes with the thing the app exists to show.

import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet, Text, View, Easing } from 'react-native';
import type { SkyConditions } from '../astro/lightPollution';

const CYAN = '#35e0ff';
const AMBER = '#ffb84d';
const DIM = '#7f92a8';
const RED = '#ff4d6d';

// ---------------------------------------------------------------------------

export type VoiceChipState =
  | 'off'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'error'
  | 'fallback';

const CHIP: Record<VoiceChipState, { color: string; label: string }> = {
  off: { color: DIM, label: 'VOICE OFF' },
  connecting: { color: AMBER, label: 'CONNECTING' },
  listening: { color: CYAN, label: 'LISTENING' },
  speaking: { color: CYAN, label: 'SPEAKING' },
  error: { color: RED, label: 'VOICE ERROR' },
  fallback: { color: AMBER, label: 'LOCAL VOICE' },
};

const BAR_WEIGHTS = [0.55, 0.85, 1, 0.8, 0.5];

export function VoiceChip({
  state,
  onPress,
}: {
  state: VoiceChipState;
  onPress: () => void;
}) {
  const { color, label } = CHIP[state];
  const animating = state === 'speaking' || state === 'connecting';
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!animating) {
      anim.stopAnimation();
      anim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 1, duration: 420, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
        Animated.timing(anim, { toValue: 0, duration: 420, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [animating, anim]);

  return (
    <Pressable onPress={onPress} style={[styles.chip, { borderColor: `${color}55` }]}>
      <View style={styles.equalizer}>
        {BAR_WEIGHTS.map((w, i) => (
          <Animated.View
            key={i}
            style={{
              width: 3,
              borderRadius: 2,
              backgroundColor: color,
              opacity: state === 'off' ? 0.5 : 0.95,
              height: animating
                ? anim.interpolate({ inputRange: [0, 1], outputRange: [4, 4 + 13 * w] })
                : 4 + 8 * w,
            }}
          />
        ))}
      </View>
      <Text style={[styles.chipLabel, { color }]}>{label}</Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------

export function BortleBadge({ conditions, estimated }: { conditions: SkyConditions; estimated: boolean }) {
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeTitle}>BORTLE {conditions.bortle.cls}</Text>
      <Text style={styles.badgeSub}>
        {conditions.bortle.label} · µ {conditions.mu.toFixed(2)}
      </Text>
      {estimated && <Text style={styles.badgeWarn}>estimated brightness</Text>}
    </View>
  );
}

// ---------------------------------------------------------------------------

export function StarCounter({ visible, hidden }: { visible: number; hidden: number }) {
  return (
    <View style={styles.counter}>
      <Text style={styles.counterMain}>
        <Text style={{ color: CYAN }}>{visible.toLocaleString()}</Text>
        <Text style={styles.counterDim}> visible</Text>
      </Text>
      {hidden > 0 && (
        <Text style={styles.counterMain}>
          <Text style={{ color: AMBER }}>{hidden.toLocaleString()}</Text>
          <Text style={styles.counterDim}> hidden by the city</Text>
        </Text>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------

export function RevealToggle({
  revealed,
  onToggle,
  busy,
}: {
  revealed: boolean;
  onToggle: () => void;
  busy: boolean;
}) {
  return (
    <Pressable
      onPress={onToggle}
      disabled={busy}
      style={({ pressed }) => [
        styles.toggle,
        revealed && styles.toggleOn,
        pressed && { opacity: 0.75 },
      ]}
    >
      <Text style={[styles.toggleText, revealed && { color: '#04121a' }]}>
        {revealed ? 'SHOW THE CITY SKY' : 'REMOVE LIGHT POLLUTION'}
      </Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------

/** Shown while the phone is aimed at the ground — the altitude gate. */
export function PointPrompt({ visible }: { visible: boolean }) {
  const fade = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(fade, {
      toValue: visible ? 1 : 0,
      duration: 350,
      useNativeDriver: true,
    }).start();
  }, [visible, fade]);

  return (
    <Animated.View style={[styles.prompt, { opacity: fade }]} pointerEvents="none">
      <Text style={styles.promptText}>Raise your phone to the sky</Text>
    </Animated.View>
  );
}

// ---------------------------------------------------------------------------

export function FeaturedStar({ label, hidden }: { label: string | null; hidden: boolean }) {
  if (!label) return null;
  return (
    <View style={styles.featured} pointerEvents="none">
      <Text style={styles.featuredName}>{label}</Text>
      {hidden && <Text style={styles.featuredHidden}>hidden by light pollution</Text>}
    </View>
  );
}

// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 7,
    paddingLeft: 10,
    paddingRight: 12,
    borderRadius: 999,
    backgroundColor: 'rgba(6,9,16,0.62)',
    borderWidth: 1,
  },
  equalizer: { flexDirection: 'row', alignItems: 'flex-end', gap: 2.5, height: 18 },
  chipLabel: { fontSize: 10, letterSpacing: 2 },

  badge: {
    backgroundColor: 'rgba(6,9,16,0.62)',
    borderColor: 'rgba(53,224,255,0.25)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 6,
    paddingHorizontal: 11,
  },
  badgeTitle: { color: CYAN, fontSize: 11, letterSpacing: 2, fontWeight: '600' },
  badgeSub: { color: DIM, fontSize: 10, marginTop: 2 },
  badgeWarn: { color: AMBER, fontSize: 9, marginTop: 2, fontStyle: 'italic' },

  counter: { alignItems: 'center', gap: 2 },
  counterMain: { fontSize: 15, fontWeight: '600' },
  counterDim: { color: DIM, fontWeight: '400', fontSize: 13 },

  toggle: {
    paddingVertical: 15,
    paddingHorizontal: 26,
    borderRadius: 14,
    backgroundColor: 'rgba(53,224,255,0.14)',
    borderColor: 'rgba(53,224,255,0.45)',
    borderWidth: 1,
  },
  toggleOn: { backgroundColor: CYAN, borderColor: CYAN },
  toggleText: { color: CYAN, fontSize: 13, letterSpacing: 2, fontWeight: '600' },

  prompt: {
    position: 'absolute',
    top: '46%',
    alignSelf: 'center',
    backgroundColor: 'rgba(6,9,16,0.7)',
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 999,
  },
  promptText: { color: '#dbe7f5', fontSize: 14, letterSpacing: 1 },

  featured: { alignItems: 'center', gap: 3 },
  featuredName: { color: '#eaf4ff', fontSize: 20, fontWeight: '300', letterSpacing: 3 },
  featuredHidden: { color: AMBER, fontSize: 11, letterSpacing: 1 },
});
