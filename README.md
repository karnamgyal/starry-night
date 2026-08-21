# Starry Night

Hold your phone up to the sky. See the stars the city lets through. Tap **Remove
Light Pollution**, and the ones you're being denied bloom into place over the
real world — from real astronomical data, positioned where each star actually
is. Point at any star and a voice tells you what you're looking at.

---

## Status

| Piece | State |
|---|---|
| Star catalog (HYG v4.1, 15,598 stars to mag 7) | ✅ built, verified against known values |
| Alt/Az positioning + precession | ✅ verified to arcseconds against `astronomy-engine` |
| Quaternion anchoring | ✅ 10 frame checks pass, incl. statelessness proof |
| Light pollution → Bortle → limiting magnitude | ✅ verified endpoints |
| Star renderer (expo-gl + three) | ✅ written, typechecks — **needs on-device run** |
| iOS vs Android attitude conventions | ✅ platform adapter + runtime gravity probe, 11 test vectors |
| ElevenLabs voice agent | ✅ wired — **dev build only, not Expo Go** |
| VIIRS radiance raster | ⚠️ **not bundled** — see [Known gap](#known-gap-the-viirs-raster) |

Everything typechecks and both test suites pass on the desk. Nothing here has
been run on a phone yet — that's the next step and the one that matters.

---

## Run it — Expo Go on iPhone

```bash
npm install
```

```bash
npx expo start
```

Scan the QR with the **Expo Go** app on your iPhone. No Xcode, no Mac, no Apple
Developer account, no native build — which is the whole point on Windows.

**Works in Expo Go:** live camera, the star field, quaternion anchoring, the
light-pollution toggle and bloom, the counter, the Bortle badge, the altitude
gate, and voice narration via on-device TTS reading the same catalog facts.

**Does not work in Expo Go:** the ElevenLabs *conversational* agent. The SDK
depends on LiveKit's WebRTC native module, and Expo Go cannot load native
modules. The app detects this at startup and falls back automatically — it does
not crash, and it does not pretend. `src/voice/voiceRuntime.ts` probes for a real
`RTCPeerConnection` rather than trusting the import, because the SDK is plain JS
and imports fine under Expo Go even though it cannot function.

### If you later want the conversational agent

You need a development build. On Windows that means EAS Build (cloud macOS
runners) plus an Apple Developer account for device provisioning:

```bash
npx eas build --profile development --platform ios
```

Then `npm run start:dev-client`. Nothing else about the app changes.

---

## Verify before you trust it

```bash
npm test
```

Two suites, both of which run without a phone, a network, or a microphone:

**`src/ar/attitude.test-vectors.ts`** — states a physical pose in plain language
("screen down, rear camera at the zenith") and asserts where the bore-sight must
point. This is what catches the "sky is 90° wrong" class of bug on the desk
instead of on a rooftop at 2am. It also proves the property everything else
rests on: the bore-sight is **bit-identical** after a 2,000-step excursion
through the zenith and across the yaw wrap.

**`src/astro/sky.test-vectors.ts`** — checks the sky against facts that are true
independently of this codebase: Polaris sits at an altitude equal to your
latitude, Betelgeuse–Rigel is 18.6° apart and stays that way as the Earth turns,
Vega recurs after a *sidereal* day (23h56m) and not a solar one, and every
city-visible star is a strict subset of the dark-sky-visible set.

---

## Anchoring: why the stars don't drift

This is the difference between AR and dots on glass. With a voice agent naming
the bore-sight star, it's also correctness-critical: if the sky slides, the agent
describes the wrong star with total confidence.

**The core property is that nothing accumulates.** Every frame recomputes from
absolutes:

- star direction ← RA/Dec + time + location (from the catalog)
- camera direction ← the OS fusion quaternion (from `DeviceMotion`)
- screen position ← project one through the other

`cameraQuaternion()` is a **pure function**. Pan away and back and you get
bit-identical output, because the second evaluation doesn't inherit anything
from the first. Contrast the approach that *does* rot: integrating gyro deltas,
or moving the stars to match the phone — there, every frame's error is banked,
and it's visible within seconds.

Five rules, each killing a distinct drift source:

1. **Use fused attitude, never raw gyro.** `DeviceMotion.rotation` is already
   fused in hardware (CoreMotion / rotation-vector). Hand-integrating gyro
   drifts in seconds.
2. **Quaternions end to end.** Euler angles gimbal-lock near vertical — exactly
   where stargazers point. See the `screen down, rear camera at the zenith` test.
3. **The world is fixed; only the camera moves.** The sky sphere is rebuilt on a
   30-second cadence, never per frame. Per frame we do one quaternion copy.
4. **Match the Three.js FOV to the physical camera.** Mismatch makes stars slide
   as you pan — slow and queasy, and it looks like broken tracking even when the
   maths is perfect. `DEFAULT_FOV_DEG = 58` in `src/render/SkyView.tsx` is a
   calibration constant: pin a star to a real landmark, sweep, adjust until it
   holds.
5. **Convert frames once, explicitly.** `Q_ENU_TO_THREE` in `src/ar/attitude.ts`
   is derived in a comment and proven by the test vectors, not discovered by
   flipping signs until it looked right.

### The platform trap, and how it's settled

`expo-sensors` reports `rotation.{alpha,beta,gamma}` on both platforms, but the
numbers mean different things and the identical field names hide it:

| | Source | Reference frame |
|---|---|---|
| **Android** | `SensorManager.getOrientation()`, negated toward W3C | **ENU** (East-North-Up) |
| **iOS** | raw CoreMotion `yaw/pitch/roll`, unadapted | **NWU** (North-West-Up) |

Treating iOS as W3C rotates the entire sky 90°. `AttitudeConvention` handles the
frame difference; the NWU→ENU turn is a documented +90° about vertical, so that
part is solid.

The Euler **composition order** is not solid — Apple documents the axes and signs
of `CMAttitude` but never the order the three angles compose in. So rather than
guess, `resolveConvention()` measures it: `DeviceMotion` also delivers
`accelerationIncludingGravity`, an independent read of which way is down, and a
correct device→ENU quaternion has to rotate that onto world-down. We score every
candidate (Z-X-Y vs Y-X-Z, both gravity signs) over the first two dozen
*genuinely tilted* samples and lock in the winner.

Gravity constrains pitch and roll but not yaw — which is exactly the right split:
yaw comes from the documented reference frame, pitch/roll from measurement.

The probe refuses to commit unless the winner is both accurate and clearly ahead.
On synthetic data it recovers the true order at 0.0000° residual against 42.16°
for the runner-up, and correctly reports low confidence for a phone lying flat,
where the orders are genuinely indistinguishable.

**What still moves, and why none of it is drift:**

- **Heading can wander as a whole.** The magnetometer gives absolute yaw, and
  near steel it shifts. When it does, the *entire sky rotates rigidly* — the
  constellations stay perfect relative to each other. Correct it with the yaw
  trim (`attitude.adjustYaw`). Indoors, prefer a rock-steady sky slightly off
  north over a true-north sky that jitters.
- **Fast pans settle.** The slerp filter (0.15) trails during motion and
  converges when you stop. Error shrinks; it never banks.
- **The star genuinely moved.** ~15 arcsec/second. Look away two minutes and
  it's really ~0.5° along. That's the sky, not a bug.

---

## The data

**Stars — HYG v4.1** (Hipparcos + Yale Bright Star + Gliese), CC BY-SA 4.0.
`npm run build:catalog` downloads the 34 MB source, trims to mag ≤ 7, and emits a
0.5 MB columnar JSON. It's a *build* step, not a runtime fetch — a demo that
needs a network call is a demo that fails in front of judges.

Spot-checked against known values: Sirius 8.6 ly, Vega 25 ly, Rigel B8Ia,
Betelgeuse M2Ib.

> ⚠️ HYG puts **Betelgeuse at 497.9 ly**, not the 550 in the original pitch.
> Modern estimates range 400–650 — the parallax is genuinely uncertain. The
> agent says what the catalog says. That's the whole grounding discipline in one
> example.

**Light pollution** — radiance → sky brightness → limiting magnitude:

```
μ    = -2.5·log₁₀( 10^(-0.4·22) + k·R )     k anchored so R=50 → μ≈17
m_lim = 0.426·μ - 2.365 - 2.5·log₁₀(F)      Crumey, F = 1.8
```

Brightness is combined in **linear luminance**, not magnitudes — magnitudes are
logarithmic and adding them directly is the most common bug in light-pollution
code. It always errs the same way: cities come out darker than they are, which
would quietly undersell the entire demo.

**Atmospheric extinction** is applied per star (Kasten-Young airmass, 0.2
mag/airmass). Without it the app claims thousands of visible stars sitting on the
horizon — wrong, and the first thing an astronomer in the room would catch.

At Bortle 9 / mag 4.2 the model gives **180 visible, 1,948 hidden** — close to
the 120/1,847 in the original pitch, but computed rather than estimated.

---

## The voice agent

The agent's value isn't that it can discuss stars — it's that it discusses **the
star you're pointing at**, using **your** light-pollution result.

- `src/voice/agentFacts.ts` builds a fact sheet per star: catalog magnitude,
  apparent magnitude after extinction, distance, spectral type, temperature from
  B–V, and crucially a **visibility verdict** — is this star hidden by *your*
  skyglow right now?
- `AGENT_PROMPT` makes admitting a gap the explicitly correct move. Every factual
  claim must come from the fact sheet; mythology and history are unrestricted
  because they aren't measurements.
- Context is pushed via `sendContextualUpdate` only when the bore-sight star
  *changes* and has held for 900 ms — so sweeping across the sky doesn't fire
  twenty updates or make the agent interrupt itself.
- Three pull tools (`get_current_star`, `get_sky_report`, `get_hidden_count`)
  read through a ref, so they answer with data current at *call* time rather than
  from a stale closure.

Tools are declared via `ConversationProvider` options rather than
`useConversationClientTool`, because the installed `@elevenlabs/react-native`
build doesn't re-export that hook.

---

## Known gap: the VIIRS raster

`src/astro/radianceSource.ts` currently returns a **calibrated estimate**, not a
measurement, and labels itself as such — the Bortle badge shows "estimated
brightness" so nothing on screen claims more than it can support.

Everything downstream of that one function is real and tested. To close it:
downsample the VIIRS night-lights composite into a global PNG encoding radiance,
ship it as an asset, and sample the pixel at the observer's lat/lon. The function
is already `async` so the swap doesn't ripple outward.

---

## Layout

```
src/
  ar/
    attitude.ts               the anchoring maths — pure, no React, no sensors
    attitude.test-vectors.ts  10 checks incl. the statelessness proof
    useAttitude.ts            DeviceMotion subscription (ref-based, never re-renders)
  astro/
    horizon.ts                one EQJ→HOR matrix for the whole catalog
    catalog.ts                the sky model: positions, extinction, bore-sight search
    lightPollution.ts         radiance → μ → Crumey → Bortle
    radianceSource.ts         ⚠️ the one un-fed seam
    useSky.ts                 location + the 30 s rebuild cadence
    sky.test-vectors.ts       end-to-end astronomy checks
  render/
    glRenderer.ts             three.js ⇄ expo-gl binding (no expo-three)
    starField.ts              B–V → temperature → colour; magnitude → size
    SkyView.tsx               the render loop: copy a quaternion, draw
  voice/
    agentFacts.ts             grounding — the fact sheets and the prompt
    VoiceLayer.tsx            ElevenLabs provider, bore-sight tracking, tools
    fallbackSpeech.ts         expo-speech path, same facts, no model
  ui/Hud.tsx                  edge-based overlay
```

**Why no `expo-three`:** it peers `three@^0.166` and conflicts with the version
here. The binding it provides is ~20 lines (`src/render/glRenderer.ts`), and it
wasn't worth an unmaintained package underneath the most important layer.

---

## Next

1. **Run it on a phone.** Nothing here has touched hardware. Ground-truth the
   sky against the Moon — `astronomy-engine` gives its exact position, and it's
   the one target you can see and verify by eye.
2. **Calibrate `DEFAULT_FOV_DEG`.** Ten minutes, and it's the difference between
   "locked" and "sliding".
3. **Bake the VIIRS raster.**
4. **Create the ElevenLabs agent** and drop its id in `.env`.
