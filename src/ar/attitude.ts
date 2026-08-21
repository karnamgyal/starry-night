// attitude.ts — fused device attitude -> Three.js camera orientation.
//
// This module is the whole AR illusion. If it is wrong, the stars slide over the
// real sky and the app reads as "dots on glass"; worse, the voice agent narrates
// whatever star drifted under the bore-sight instead of the one you are aiming at.
//
// Four rules, each fixing a distinct drift source:
//   1. Use the OS sensor-fusion output (DeviceMotion.rotation), never raw gyro.
//      Hand-integrated gyro drifts visibly within seconds.
//   2. Carry orientation as a quaternion end to end. Euler angles gimbal-lock
//      near vertical, which is exactly where a stargazing user points.
//   3. Keep the sky fixed in world space and rotate only the camera. We never
//      move stars to chase the phone.
//   4. Convert between frames ONCE, with an explicit, tested correction — not
//      with sign flips discovered by trial and error.

import * as THREE from 'three';

/**
 * Frames involved, stated precisely so the correction below is checkable.
 *
 * DEVICE frame (W3C DeviceOrientation, what expo-sensors reports):
 *   +X right of the screen, +Y top of the screen, +Z out through the screen.
 *   The rear camera therefore looks along DEVICE -Z.
 *
 * W3C WORLD frame (the frame alpha/beta/gamma are expressed in) is ENU:
 *   +X East, +Y North, +Z Up.
 *   The rotation is intrinsic Z-X'-Y'': R = Rz(alpha) * Rx(beta) * Ry(gamma),
 *   mapping DEVICE vectors into ENU.
 *
 * THREE world frame (ours):
 *   +X East, +Y Up, +Z South  ->  North is -Z.
 *   Chosen so an identity-rotation Three.js camera (which looks down local -Z)
 *   looks due North at the horizon. That makes the identity case meaningful and
 *   easy to eyeball during calibration.
 *
 * ENU -> THREE is (e, n, u) -> (e, u, -n), which is exactly Rx(-90 deg).
 */
const Q_ENU_TO_THREE = new THREE.Quaternion().setFromAxisAngle(
  new THREE.Vector3(1, 0, 0),
  -Math.PI / 2
);

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

export type DeviceRotation = {
  /** rotation about Z (yaw / heading), radians */
  alpha: number;
  /** rotation about X (front-back tilt), radians */
  beta: number;
  /** rotation about Y (left-right roll), radians */
  gamma: number;
};

/**
 * expo-sensors reports `rotation.{alpha,beta,gamma}` on both platforms, but the
 * numbers mean DIFFERENT THINGS, and the field names hide it. Read the native
 * source, not the docs:
 *
 *   ANDROID (DeviceMotionModule.kt) — SensorManager.getOrientation(), then
 *     alpha = -azimuth, beta = -pitch, gamma = roll. The negations exist to
 *     approximate the W3C DeviceOrientation convention, in an ENU reference
 *     frame (+X East, +Y North, +Z Up).
 *
 *   iOS (DeviceMotionModule.swift) — raw CoreMotion, unadapted:
 *     alpha = attitude.yaw, beta = attitude.pitch, gamma = attitude.roll,
 *     in reference frame `xMagneticNorthZVertical`, which is NWU
 *     (+X North, +Y West, +Z Up).
 *
 * Treating iOS as W3C rotates the whole sky by 90 degrees. This is precisely the
 * "sky is 90 degrees wrong" bug the test vectors exist to catch, and it hides
 * behind identical property names on both platforms.
 */
export type AttitudeConvention = 'w3c-enu' | 'ios-coremotion-nwu';

/**
 * The Euler composition order.
 *
 * Apple documents the AXES and SIGNS of CMAttitude's yaw/pitch/roll (+yaw about
 * Z counter-clockwise, +pitch about X, +roll about Y, right-hand rule) but NOT
 * the order the three compose in. Neither does any mirror of their docs. Z-X-Y
 * is the standard reading, and Y-X-Z is the plausible alternative.
 *
 * Rather than pick one and hope, we settle it at runtime against gravity — see
 * gravityResidual() below. An assumption you can measure is not an assumption.
 */
export type EulerOrder = 'ZXY' | 'YXZ';

/**
 * NWU components (north, west, up) expressed in ENU are (-west, north, up),
 * which is a +90 degree rotation about the shared vertical axis. Folding it into
 * the yaw term is why the iOS branch below is a single offset rather than a
 * separate matrix.
 */
const NWU_TO_ENU_YAW = Math.PI / 2;

const CONVENTION_SPEC: Record<AttitudeConvention, { yawOffset: number; order: EulerOrder }> = {
  // Android: expo-sensors adapts SensorManager.getOrientation() toward W3C, in ENU.
  'w3c-enu': { yawOffset: 0, order: 'ZXY' },
  // iOS: raw CoreMotion in NWU; the +90 degrees is the documented NWU->ENU turn.
  'ios-coremotion-nwu': { yawOffset: NWU_TO_ENU_YAW, order: 'ZXY' },
};

/**
 * Build the device->ENU quaternion from fused Euler angles.
 *
 * We compose explicitly with setFromAxisAngle rather than THREE.Euler with an
 * order string. The Euler-order convention is a classic source of silent
 * 90-degree bugs, and being explicit here makes R = Rz*Rx*Ry literally readable
 * in the code. In Three.js, (q1 * q2) applied to v means q1 * (q2 * v), so the
 * multiplication order below reads exactly as the matrix product.
 *
 * Both conventions DEFAULT to the Z-X'-Y'' composition; only the yaw datum
 * differs. Apple never documented CoreMotion's order, so the default is a
 * reasoned guess — but it is not load-bearing: resolveConvention() measures the
 * real answer against gravity at runtime and overrides it. See below.
 */
export function deviceQuaternion(
  rotation: DeviceRotation,
  convention: AttitudeConvention = 'w3c-enu',
  out = new THREE.Quaternion(),
  orderOverride?: EulerOrder
): THREE.Quaternion {
  const spec = CONVENTION_SPEC[convention];
  const order = orderOverride ?? spec.order;

  const qz = new THREE.Quaternion().setFromAxisAngle(AXIS_Z, rotation.alpha + spec.yawOffset);
  const qx = new THREE.Quaternion().setFromAxisAngle(AXIS_X, rotation.beta);
  const qy = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, rotation.gamma);

  // Yaw stays outermost either way — it is the heading, and it must be applied
  // in the reference frame. Only the inner two swap.
  return order === 'ZXY'
    ? out.copy(qz).multiply(qx).multiply(qy)
    : out.copy(qz).multiply(qy).multiply(qx);
}

/**
 * Settle the Euler order empirically, using gravity as ground truth.
 *
 * `DeviceMotion` hands us `accelerationIncludingGravity` alongside the attitude:
 * an INDEPENDENT measurement of which way is down, expressed in the device
 * frame. A correct device->ENU quaternion must rotate that vector onto the world
 * down axis. A wrong Euler order will not, except in degenerate poses.
 *
 * So we do not have to know what Apple never wrote down — we can measure which
 * answer is right, on the actual handset, in the first second of runtime.
 *
 * Returns the angular error in degrees. Lower is better; near zero is correct.
 * Gravity constrains pitch and roll but says nothing about yaw, which is exactly
 * the split we want: the yaw datum comes from the documented reference frame
 * (solid), and the pitch/roll composition comes from this (measured).
 *
 * @param gravityDevice device-frame vector pointing along gravity. Sign is
 *   handled by the caller trying both, since iOS reports gravity pointing down
 *   while Android's accelerometer convention points the opposite way.
 */
export function gravityResidual(
  rotation: DeviceRotation,
  gravityDevice: { x: number; y: number; z: number },
  convention: AttitudeConvention,
  order: EulerOrder
): number {
  const len = Math.hypot(gravityDevice.x, gravityDevice.y, gravityDevice.z);
  if (len < 1e-6) return Infinity;

  const q = deviceQuaternion(rotation, convention, new THREE.Quaternion(), order);
  const v = new THREE.Vector3(
    gravityDevice.x / len,
    gravityDevice.y / len,
    gravityDevice.z / len
  ).applyQuaternion(q);

  // In ENU, down is -Z. Chord form rather than acos(dot): well conditioned near
  // zero error, which is the whole region we are trying to resolve.
  const chord = Math.hypot(v.x, v.y, v.z + 1);
  return (2 * Math.asin(Math.min(1, chord / 2)) * 180) / Math.PI;
}

export type ConventionProbeSample = {
  rotation: DeviceRotation;
  gravity: { x: number; y: number; z: number };
};

export type ConventionVerdict = {
  order: EulerOrder;
  /** Sign applied to the reported gravity vector to make it point downward. */
  gravitySign: 1 | -1;
  /** Mean residual of the winner, degrees. */
  residual: number;
  /** Mean residual of the runner-up — the margin is how much to trust this. */
  runnerUp: number;
  confident: boolean;
};

/**
 * Score every candidate against a window of samples and pick the winner.
 *
 * Samples must include some genuine tilt: a phone lying perfectly flat cannot
 * distinguish the orders, because every candidate agrees when pitch and roll are
 * both zero. The caller keeps feeding samples until the verdict is confident.
 */
export function resolveConvention(
  samples: ConventionProbeSample[],
  convention: AttitudeConvention
): ConventionVerdict {
  const candidates: Array<{ order: EulerOrder; gravitySign: 1 | -1 }> = [
    { order: 'ZXY', gravitySign: 1 },
    { order: 'ZXY', gravitySign: -1 },
    { order: 'YXZ', gravitySign: 1 },
    { order: 'YXZ', gravitySign: -1 },
  ];

  const scored = candidates.map((c) => {
    let total = 0;
    for (const s of samples) {
      total += gravityResidual(
        s.rotation,
        { x: s.gravity.x * c.gravitySign, y: s.gravity.y * c.gravitySign, z: s.gravity.z * c.gravitySign },
        convention,
        c.order
      );
    }
    return { ...c, residual: samples.length ? total / samples.length : Infinity };
  });

  scored.sort((a, b) => a.residual - b.residual);
  const [best, second] = scored;

  return {
    order: best.order,
    gravitySign: best.gravitySign,
    residual: best.residual,
    runnerUp: second.residual,
    // Demand both a small absolute error and a clear margin. Without the margin
    // a flat, untilted phone would "confidently" pick an arbitrary winner.
    confident: best.residual < 5 && second.residual - best.residual > 10,
  };
}

export type AttitudeOptions = {
  /**
   * Yaw trim about world-up, radians. Absorbs three things at once:
   * magnetic-vs-true-north declination (BOTH platforms report magnetic north,
   * while astronomy-engine returns true-north azimuth), the user's manual drag
   * correction when the magnetometer is confused indoors, and any residual
   * error in the platform convention above.
   */
  yawTrim?: number;
  /**
   * Screen rotation relative to portrait, radians. Zero while the app is locked
   * to portrait (which it is). Kept explicit so unlocking orientation later is a
   * one-line change instead of a re-derivation.
   */
  screenAngle?: number;
  /** Which platform convention the raw angles follow. */
  convention?: AttitudeConvention;
  /** Measured Euler order; overrides the convention default when known. */
  eulerOrder?: EulerOrder;
};

/**
 * Full device -> Three.js camera world quaternion.
 *
 *   q_camera = qYawTrim * Q_ENU_TO_THREE * q_device * qScreen
 *
 * Read right to left: undo screen rotation, lift device vectors into ENU,
 * rotate ENU into our Three world, then apply the heading trim in world space.
 *
 * Because the Three.js camera looks along its own local -Z and the rear camera
 * also looks along device -Z, no extra "camera looks the other way" flip is
 * needed. That coincidence is load-bearing -- see the unit checks in
 * attitude.test-vectors.ts before changing any of this.
 */
export function cameraQuaternion(
  rotation: DeviceRotation,
  opts: AttitudeOptions = {},
  out = new THREE.Quaternion()
): THREE.Quaternion {
  const { yawTrim = 0, screenAngle = 0, convention = 'w3c-enu', eulerOrder } = opts;

  deviceQuaternion(rotation, convention, out, eulerOrder);
  out.premultiply(Q_ENU_TO_THREE);

  if (screenAngle !== 0) {
    out.multiply(new THREE.Quaternion().setFromAxisAngle(AXIS_Z, -screenAngle));
  }
  if (yawTrim !== 0) {
    out.premultiply(new THREE.Quaternion().setFromAxisAngle(AXIS_Y, yawTrim));
  }
  return out;
}

/**
 * Critically damped-ish smoother.
 *
 * Slerp toward the newest reading each frame instead of snapping to it. Too much
 * smoothing and the sky lags behind the phone (reads as broken); too little and
 * bright stars tremble against the camera noise. ~0.15 at 60 Hz is the usable
 * middle -- tune it live with the debug HUD, not by guessing.
 */
export class AttitudeFilter {
  readonly current = new THREE.Quaternion();
  private readonly target = new THREE.Quaternion();
  private primed = false;

  constructor(public smoothing = 0.15) {}

  /** Feed a raw fused reading; returns the smoothed camera quaternion. */
  update(rotation: DeviceRotation, opts: AttitudeOptions = {}): THREE.Quaternion {
    cameraQuaternion(rotation, opts, this.target);

    // First reading snaps, so the sky does not visibly swing into place on open.
    if (!this.primed) {
      this.current.copy(this.target);
      this.primed = true;
      return this.current;
    }

    // Quaternions double-cover rotations: q and -q are the same orientation but
    // slerp between them takes the long way around, which shows up as a violent
    // spin. Flip to the near hemisphere first.
    if (this.current.dot(this.target) < 0) {
      this.target.set(-this.target.x, -this.target.y, -this.target.z, -this.target.w);
    }

    this.current.slerp(this.target, this.smoothing);
    return this.current;
  }

  reset() {
    this.primed = false;
  }
}

/** Unit vector the rear camera is pointing along, in Three world coordinates. */
export function boresightVector(
  q: THREE.Quaternion,
  out = new THREE.Vector3()
): THREE.Vector3 {
  return out.set(0, 0, -1).applyQuaternion(q);
}

/**
 * Bore-sight direction as altitude/azimuth, degrees.
 * Azimuth is measured from true North increasing toward East, matching
 * astronomy-engine's convention so the two can be compared directly.
 */
export function boresightAltAz(q: THREE.Quaternion): { altitude: number; azimuth: number } {
  const v = boresightVector(q);
  const altitude = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(v.y, -1, 1)));
  // World is +X East, -Z North, so azimuth from North toward East is atan2(x, -z).
  let azimuth = THREE.MathUtils.radToDeg(Math.atan2(v.x, -v.z));
  if (azimuth < 0) azimuth += 360;
  return { altitude, azimuth };
}
