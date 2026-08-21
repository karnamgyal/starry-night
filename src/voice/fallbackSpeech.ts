// fallbackSpeech.ts — device TTS narration when the agent is unavailable.
//
// Used in two situations: running in Expo Go (where the ElevenLabs SDK's WebRTC
// native module cannot load at all), and running without an agent id configured.
//
// The sentences are composed deterministically from the same catalog fields the
// agent gets. That is the honest version of a fallback: you lose conversation,
// you do not lose correctness. Nothing here can say anything the data does not
// support, because there is no model in the loop to invent with.

import * as Speech from 'expo-speech';
import type { StarBrief } from './agentFacts';
import { starFacts } from '../astro/catalog';

const CONSTELLATION_PHRASE: Record<string, string> = {
  Ori: 'in Orion', UMa: 'in the Big Dipper', UMi: 'in the Little Dipper',
  Cas: 'in Cassiopeia', Cyg: 'in Cygnus', Lyr: 'in Lyra', Aql: 'in Aquila',
  Sco: 'in Scorpius', Tau: 'in Taurus', Gem: 'in Gemini', Leo: 'in Leo',
  CMa: 'in Canis Major', Boo: 'in Bootes', Vir: 'in Virgo', Per: 'in Perseus',
  And: 'in Andromeda', Peg: 'in Pegasus', Aur: 'in Auriga', Sgr: 'in Sagittarius',
};

function spectralPhrase(sp?: string): string | null {
  if (!sp) return null;
  const c = sp[0]?.toUpperCase();
  const isSupergiant = /(?:^|[^IVX])I(?:a|b)?(?:$|[^IVX])/.test(sp);
  if (c === 'M' && isSupergiant) return 'a red supergiant';
  if (c === 'M') return 'a cool red star';
  if (c === 'O' || c === 'B') return isSupergiant ? 'a blue supergiant' : 'a hot blue-white star';
  if (c === 'A') return 'a white star';
  if (c === 'F') return 'a yellow-white star';
  if (c === 'G') return 'a yellow star like our Sun';
  if (c === 'K') return 'an orange star';
  return null;
}

/**
 * One spoken sentence about a star, assembled from catalog fields.
 *
 * Clauses are appended only when the underlying field exists, so a star with no
 * measured distance simply does not get a distance clause. That is why this is
 * safe to ship without review of every one of the 15,598 possible outputs.
 */
export function spokenLine(brief: StarBrief): string {
  const f = starFacts(brief.index);
  const parts: string[] = [];

  const where = f?.c ? CONSTELLATION_PHRASE[f.c] ?? null : null;
  parts.push(where ? `That's ${brief.label}, ${where}.` : `That's ${brief.label}.`);

  const spec = spectralPhrase(f?.sp);
  if (spec && f?.ly != null) {
    parts.push(`It's ${spec}, ${Math.round(f.ly)} light-years away.`);
  } else if (spec) {
    parts.push(`It's ${spec}.`);
  } else if (f?.ly != null) {
    parts.push(`It's ${Math.round(f.ly)} light-years away.`);
  }

  if (brief.hiddenByLightPollution) {
    parts.push(`And the city is hiding it from you right now.`);
  }

  return parts.join(' ');
}

export type FallbackNarrator = {
  say: (brief: StarBrief) => void;
  stop: () => void;
};

/**
 * Speaks at most one star at a time, and never re-announces the star it is
 * already on. Without the guard, a hand resting near a boundary produces a
 * stutter of repeated announcements.
 */
export function createFallbackNarrator(): FallbackNarrator {
  let lastIndex: number | null = null;

  return {
    say(brief) {
      if (lastIndex === brief.index) return;
      lastIndex = brief.index;
      Speech.stop();
      Speech.speak(spokenLine(brief), { rate: 0.96, pitch: 1.0 });
    },
    stop() {
      lastIndex = null;
      Speech.stop();
    },
  };
}
