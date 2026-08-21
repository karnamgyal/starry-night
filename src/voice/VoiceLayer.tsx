// VoiceLayer.tsx — the ElevenLabs conversational agent, wired to the bore-sight.
//
// Why this file exists at all: the agent's value is not that it can talk about
// stars, it is that it talks about THE star you are pointing at, using YOUR
// light-pollution result. That binding is the whole feature, and it is what the
// rest of this file is careful about.
//
// Requires a development build. The SDK depends on LiveKit's WebRTC native
// module and cannot run in Expo Go — see the README.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, PermissionsAndroid } from 'react-native';
import {
  ConversationProvider,
  useConversationControls,
  useConversationStatus,
  useConversationMode,
  agentSdkAvailable,
} from './voiceRuntime';
import type * as THREE from 'three';
import type { SkyModel } from '../astro/catalog';
import type { SkyConditions } from '../astro/lightPollution';
import { AGENT_PROMPT, describeSky, describeStar, type StarBrief } from './agentFacts';

/**
 * Agent id from the ElevenLabs dashboard. Public agents need nothing else to
 * start a session; a private agent additionally needs a signed URL minted by a
 * server, which is out of scope for an offline-first demo.
 */
export { agentSdkAvailable } from './voiceRuntime';

export const AGENT_ID = process.env.EXPO_PUBLIC_ELEVENLABS_AGENT_ID ?? '';

export type SkyContext = {
  sky: SkyModel;
  conditions: SkyConditions;
  pristine: SkyConditions;
  /** Live bore-sight direction, read on demand rather than per frame. */
  boresight: React.MutableRefObject<THREE.Vector3>;
  /** Current limiting magnitude, i.e. which side of the toggle we are on. */
  limitingMagnitude: number;
};

/**
 * Mutable holder for the current sky context.
 *
 * Client tools are registered once when the session starts, but they must answer
 * with data that is current at CALL time — the user will have panned, and may
 * have flipped the toggle, since the session opened. A ref sidesteps the stale
 * closure that would otherwise have the agent describing a star from a minute
 * ago with confidence.
 */
const contextRef: { current: SkyContext | null } = { current: null };

/** The star currently under the bore-sight, or null if nothing is close enough. */
function currentBrief(): StarBrief | null {
  const ctx = contextRef.current;
  if (!ctx) return null;
  const dir = ctx.boresight.current;
  const hit = ctx.sky.nearestTo({ x: dir.x, y: dir.y, z: dir.z }, { maxAngleDeg: 6 });
  if (!hit) return null;
  return describeStar(hit.index, ctx.sky, ctx.conditions, ctx.pristine);
}

/**
 * Tools the agent can pull on demand. Pull beats push for anything the user
 * might ask about out of order ("what about that one I was just on?"), and it
 * costs nothing when unused.
 */
const clientTools = {
  get_current_star: async () => {
    const brief = currentBrief();
    if (!brief) {
      return 'The user is not pointing at any catalogued star right now. Suggest they sweep slowly toward a bright one.';
    }
    return brief.facts;
  },

  get_sky_report: async () => {
    const ctx = contextRef.current;
    if (!ctx) return 'Sky data is not ready yet.';
    return describeSky(ctx.sky, ctx.conditions, ctx.pristine);
  },

  /** How much the city is costing the user, in stars, right now. */
  get_hidden_count: async () => {
    const ctx = contextRef.current;
    if (!ctx) return 'Sky data is not ready yet.';
    const now = ctx.sky.countVisible(ctx.conditions.limitingMagnitude, 0);
    const dark = ctx.sky.countVisible(ctx.pristine.limitingMagnitude, 0);
    return `Visible now: ${now}. Visible under a natural sky: ${dark}. Hidden by light pollution: ${dark - now}.`;
  },
};

export function StarryVoiceProvider({ children }: React.PropsWithChildren) {
  return (
    <ConversationProvider
      clientTools={clientTools}
      overrides={{ agent: { prompt: { prompt: AGENT_PROMPT } } }}
    >
      {children}
    </ConversationProvider>
  );
}

async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const result = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    {
      title: 'Microphone',
      message: 'Starry Night needs the microphone so you can talk to the sky guide.',
      buttonPositive: 'OK',
    }
  );
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

export type VoiceState = {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  isSpeaking: boolean;
  isListening: boolean;
  /** Star the agent currently believes the user is pointing at. */
  featured: StarBrief | null;
  start: () => Promise<void>;
  stop: () => void;
  error: string | null;
};

/**
 * Track the bore-sight and keep the agent's context fresh.
 *
 * The throttling here is the difference between a guide and a nuisance:
 *
 *  * We only act when the star under the bore-sight CHANGES, not every frame.
 *  * A new star must hold the bore-sight for DWELL_MS before we commit to it,
 *    so sweeping across the sky does not fire off twenty updates.
 *  * Updates go out as contextual updates, which inform the agent without
 *    demanding it respond — so it does not interrupt itself every time the
 *    user's hand drifts.
 */
const DWELL_MS = 900;
const SAMPLE_MS = 250;

export function useStarNarration(ctx: SkyContext | null): VoiceState {
  const controls = useConversationControls();
  const { status, message } = useConversationStatus();
  const { isSpeaking, isListening } = useConversationMode();

  const [featured, setFeatured] = useState<StarBrief | null>(null);
  const candidate = useRef<{ index: number; since: number } | null>(null);
  const committed = useRef<number | null>(null);

  contextRef.current = ctx;

  useEffect(() => {
    if (!ctx || status !== 'connected') return;

    const id = setInterval(() => {
      const dir = ctx.boresight.current;
      const hit = ctx.sky.nearestTo(
        { x: dir.x, y: dir.y, z: dir.z },
        { maxAngleDeg: 6, limitingMag: ctx.limitingMagnitude }
      );

      if (!hit) {
        candidate.current = null;
        return;
      }

      const now = Date.now();
      if (candidate.current?.index !== hit.index) {
        candidate.current = { index: hit.index, since: now };
        return;
      }
      if (now - candidate.current.since < DWELL_MS) return;
      if (committed.current === hit.index) return;

      committed.current = hit.index;
      const brief = describeStar(hit.index, ctx.sky, ctx.conditions, ctx.pristine);
      setFeatured(brief);

      // Inform, do not demand. The agent folds this into whatever it says next.
      controls.sendContextualUpdate(
        `The user is now pointing at this star. Speak about it.\n\n${brief.facts}`
      );
    }, SAMPLE_MS);

    return () => clearInterval(id);
  }, [ctx, status, controls]);

  const start = useCallback(async () => {
    if (!agentSdkAvailable) {
      throw new Error('Voice agent needs a development build — see README.');
    }
    const ok = await ensureMicPermission();
    if (!ok) throw new Error('Microphone permission denied');
    if (!AGENT_ID) {
      throw new Error(
        'No agent id. Set EXPO_PUBLIC_ELEVENLABS_AGENT_ID in .env — see README.'
      );
    }
    controls.startSession({ agentId: AGENT_ID });
  }, [controls]);

  const stop = useCallback(() => {
    committed.current = null;
    candidate.current = null;
    controls.endSession();
  }, [controls]);

  return useMemo(
    () => ({
      status,
      isSpeaking,
      isListening,
      featured,
      start,
      stop,
      error: status === 'error' ? message ?? 'Voice session failed' : null,
    }),
    [status, isSpeaking, isListening, featured, start, stop, message]
  );
}
