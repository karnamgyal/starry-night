// Entry point.
//
// registerVoiceGlobals() installs LiveKit's WebRTC shims (RTCPeerConnection,
// MediaStream, navigator.mediaDevices) onto the RN global object. The ElevenLabs
// SDK reaches for those the moment a session starts, so this must run before any
// component mounts — hence here rather than inside a hook.
//
// It is a no-op (not a crash) when the native module is absent, which is what
// lets the app still start under Expo Go with the expo-speech fallback.
import { registerRootComponent } from 'expo';

import { registerVoiceGlobals } from './src/voice/voiceRuntime';
import App from './App';

registerVoiceGlobals();

registerRootComponent(App);
