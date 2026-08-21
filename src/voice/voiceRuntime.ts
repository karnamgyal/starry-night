// voiceRuntime.ts — decide ONCE, at module load, whether the agent SDK exists.
//
// The problem this solves: @elevenlabs/react-native pulls in LiveKit's WebRTC
// native module at import time. In Expo Go that module does not exist, so a
// plain top-level import crashes the app on startup — before any of the star
// rendering, which does not need it at all. Guarding only the registerGlobals()
// call is not enough; the import itself is what fails.
//
// So we require() it defensively and, if it is absent, substitute stub hooks with
// identical shapes. The choice is made once and never changes during a session,
// which is what keeps React's rules of hooks satisfied: the same hooks are called
// in the same order on every render either way.

import type React from 'react';

export type ConversationStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

type ElevenLabsModule = {
  ConversationProvider: React.ComponentType<any>;
  useConversationControls: () => {
    startSession: (options?: any) => void;
    endSession: () => void;
    sendContextualUpdate: (text: string, options?: any) => void;
    sendUserMessage: (text: string) => void;
  };
  useConversationStatus: () => { status: ConversationStatus; message?: string };
  useConversationMode: () => { isSpeaking: boolean; isListening: boolean };
};

/**
 * Probe for LiveKit's WebRTC NATIVE module, and install its globals if present.
 *
 * This is the real capability test, and it has to be done separately from
 * importing the ElevenLabs SDK. The SDK is plain JavaScript: under Expo Go it
 * imports perfectly happily, so "did the import succeed" reports a false yes and
 * the failure surfaces much later as an opaque WebRTC error at startSession().
 * Whether `registerGlobals()` actually produced an RTCPeerConnection is the
 * question that matters, so that is the one we ask.
 */
function probeWebrtc(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { registerGlobals } = require('@livekit/react-native');
    if (typeof registerGlobals !== 'function') return false;
    registerGlobals();
    return typeof (globalThis as Record<string, unknown>).RTCPeerConnection === 'function';
  } catch {
    return false;
  }
}

const webrtcReady = probeWebrtc();

function loadElevenLabs(): { mod: ElevenLabsModule | null; reason: string | null } {
  if (!webrtcReady) {
    return {
      mod: null,
      reason:
        'Voice agent unavailable: LiveKit WebRTC native module is not present. ' +
        'This is expected in Expo Go — it cannot load native modules. The app falls ' +
        'back to on-device speech; use a development build for the live agent.',
    };
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@elevenlabs/react-native') as ElevenLabsModule;
    if (!mod?.ConversationProvider) {
      return { mod: null, reason: 'ElevenLabs SDK loaded but is missing ConversationProvider' };
    }
    return { mod, reason: null };
  } catch {
    return { mod: null, reason: 'ElevenLabs SDK failed to load.' };
  }
}

const loaded = loadElevenLabs();

/**
 * True only when BOTH the native WebRTC transport and the SDK are usable.
 * False in Expo Go, which is a supported configuration, not an error.
 */
export const agentSdkAvailable = loaded.mod !== null;
export const agentSdkUnavailableReason = loaded.reason;
export const webrtcAvailable = webrtcReady;

/** Passthrough provider used when the SDK is absent — renders children, nothing else. */
const StubProvider: React.ComponentType<any> = ({ children }: React.PropsWithChildren) =>
  children as React.ReactElement;

const noop = () => {};

export const ConversationProvider: React.ComponentType<any> =
  loaded.mod?.ConversationProvider ?? StubProvider;

export const useConversationControls: ElevenLabsModule['useConversationControls'] =
  loaded.mod?.useConversationControls ??
  (() => ({
    startSession: noop,
    endSession: noop,
    sendContextualUpdate: noop,
    sendUserMessage: noop,
  }));

export const useConversationStatus: ElevenLabsModule['useConversationStatus'] =
  loaded.mod?.useConversationStatus ?? (() => ({ status: 'disconnected' as const }));

export const useConversationMode: ElevenLabsModule['useConversationMode'] =
  loaded.mod?.useConversationMode ?? (() => ({ isSpeaking: false, isListening: false }));

/**
 * Kept as the entry-point call so index.ts reads intelligibly. The globals are
 * actually installed by probeWebrtc() at module load, which has to happen there
 * anyway to answer the availability question honestly.
 */
export function registerVoiceGlobals(): void {
  if (!webrtcReady && agentSdkUnavailableReason) {
    console.log(`[starry-night] ${agentSdkUnavailableReason}`);
  }
}
