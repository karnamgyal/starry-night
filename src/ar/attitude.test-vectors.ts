// attitude.test-vectors.ts — executable proof of the coordinate-frame correction.
//
// The "sky is 90 degrees wrong" class of bug is invisible in code review and
// expensive to find on a rooftop at 2am. These vectors pin the frame conventions
// down on the desk instead. Run with:  npx tsx src/ar/attitude.test-vectors.ts
//
// Each case states a physical pose in plain language, then asserts where the
// rear camera must be pointing in Three world coordinates (+X East, +Y Up,
// -Z North). If you change Q_ENU_TO_THREE or the multiplication order in
// cameraQuaternion, these are what tell you whether you fixed it or broke it.

import * as THREE from 'three';
import {
  AttitudeFilter,
  boresightAltAz,
  cameraQuaternion,
  deviceQuaternion,
  resolveConvention,
  type DeviceRotation,
} from './attitude';

const DEG = Math.PI / 180;

type Case = {
  pose: string;
  rotation: DeviceRotation;
  expect: { altitude: number; azimuth: number };
};

const CASES: Case[] = [
  {
    // Flat on a table, screen up, top of screen pointing North.
    // The rear camera stares straight down at the table.
    pose: 'flat on table, screen up, top toward North',
    rotation: { alpha: 0, beta: 0, gamma: 0 },
    expect: { altitude: -90, azimuth: 0 },
  },
  {
    // Held upright like taking a photo of the northern horizon.
    pose: 'upright, rear camera at the northern horizon',
    rotation: { alpha: 0, beta: 90 * DEG, gamma: 0 },
    expect: { altitude: 0, azimuth: 0 },
  },
  {
    // Same upright pose, rotated 90 degrees counterclockwise seen from above.
    // W3C alpha increases counterclockwise, so this aims the camera West.
    pose: 'upright, yawed +90 (counterclockwise from above)',
    rotation: { alpha: 90 * DEG, beta: 90 * DEG, gamma: 0 },
    expect: { altitude: 0, azimuth: 270 },
  },
  {
    pose: 'upright, yawed -90 -> camera East',
    rotation: { alpha: -90 * DEG, beta: 90 * DEG, gamma: 0 },
    expect: { altitude: 0, azimuth: 90 },
  },
  {
    // Screen facing the ground, rear camera at the zenith. This is the pose the
    // app actually lives in, and the one Euler angles would gimbal-lock on.
    pose: 'screen down, rear camera at the zenith',
    rotation: { alpha: 0, beta: 180 * DEG, gamma: 0 },
    expect: { altitude: 90, azimuth: 0 },
  },
  {
    pose: 'tilted 45 up toward North',
    rotation: { alpha: 0, beta: 135 * DEG, gamma: 0 },
    expect: { altitude: 45, azimuth: 0 },
  },
];

/** Azimuth is meaningless at the poles, so skip it when we are looking straight up/down. */
function azimuthMatters(altitude: number) {
  return Math.abs(Math.abs(altitude) - 90) > 1e-6;
}

function angleDiff(a: number, b: number) {
  let d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

let failures = 0;
const TOL = 1e-6;

for (const c of CASES) {
  const q = cameraQuaternion(c.rotation);
  const got = boresightAltAz(q);

  const altOk = Math.abs(got.altitude - c.expect.altitude) < 1e-4;
  const azOk =
    !azimuthMatters(c.expect.altitude) || angleDiff(got.azimuth, c.expect.azimuth) < 1e-4;

  const ok = altOk && azOk;
  if (!ok) failures++;
  const mark = ok ? 'PASS' : 'FAIL';
  const azText = azimuthMatters(c.expect.altitude)
    ? `az ${got.azimuth.toFixed(2)} (want ${c.expect.azimuth})`
    : 'az n/a at pole';
  console.log(
    `${mark}  ${c.pose}\n      alt ${got.altitude.toFixed(2)} (want ${c.expect.altitude}), ${azText}`
  );
}

// A quaternion path must stay unit-length and must not blow up near vertical --
// the specific failure Euler angles would give us at the zenith.
{
  const q = cameraQuaternion({ alpha: 0.3, beta: 179.9 * DEG, gamma: 0.2 });
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  const ok = Math.abs(len - 1) < TOL;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  near-zenith quaternion stays unit length (${len})`);
}

// Yaw trim must rotate the bore-sight in azimuth only, leaving altitude alone.
{
  const base = cameraQuaternion({ alpha: 0, beta: 120 * DEG, gamma: 0 });
  const trimmed = cameraQuaternion({ alpha: 0, beta: 120 * DEG, gamma: 0 }, { yawTrim: 30 * DEG });
  const a = boresightAltAz(base);
  const b = boresightAltAz(trimmed);
  const altHeld = Math.abs(a.altitude - b.altitude) < 1e-4;
  // Positive yaw trim about world +Y (up) turns the view counterclockwise from
  // above, i.e. toward decreasing compass azimuth.
  const azMoved = angleDiff(b.azimuth, a.azimuth - 30) < 1e-4;
  const ok = altHeld && azMoved;
  if (!ok) failures++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  yaw trim moves azimuth only ` +
      `(alt ${a.altitude.toFixed(2)}->${b.altitude.toFixed(2)}, az ${a.azimuth.toFixed(2)}->${b.azimuth.toFixed(2)})`
  );
}


// --- Statelessness: pan away, pan back, land in exactly the same place. ------
// This is the property that makes the bore-sight star trustworthy. Because
// cameraQuaternion is pure, returning to an attitude re-derives the same answer
// instead of inheriting whatever error a dead-reckoned integrator accumulated
// in between. Proving it here means a "the stars drifted" bug report can never
// be blamed on this layer.
{
  const home: DeviceRotation = { alpha: 0.7, beta: 115 * DEG, gamma: -0.2 };
  const before = boresightAltAz(cameraQuaternion(home));

  // A long, deliberately awkward excursion: through the zenith, past the
  // horizon, across the yaw wrap -- every place a naive implementation breaks.
  for (let i = 0; i < 2000; i++) {
    const t = i / 40;
    cameraQuaternion({
      alpha: Math.sin(t) * Math.PI * 2,
      beta: (90 + 89 * Math.sin(t * 1.7)) * DEG,
      gamma: Math.cos(t * 0.9) * (Math.PI / 2),
    });
  }

  const after = boresightAltAz(cameraQuaternion(home));
  const ok =
    Math.abs(before.altitude - after.altitude) === 0 &&
    Math.abs(before.azimuth - after.azimuth) === 0;
  if (!ok) failures++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  bore-sight is bit-identical after a 2000-step excursion ` +
      `(alt ${before.altitude.toFixed(6)}->${after.altitude.toFixed(6)}, ` +
      `az ${before.azimuth.toFixed(6)}->${after.azimuth.toFixed(6)})`
  );
}

// The smoothing filter is the one stateful piece, so it gets the weaker but
// correct guarantee: it CONVERGES back to truth rather than banking error.
{
  const home: DeviceRotation = { alpha: 0.7, beta: 115 * DEG, gamma: -0.2 };
  const truth = boresightAltAz(cameraQuaternion(home));

  const filter = new AttitudeFilter(0.15);
  filter.update(home);
  for (let i = 0; i < 500; i++) {
    filter.update({ alpha: Math.sin(i / 9) * 3, beta: (90 + 80 * Math.cos(i / 7)) * DEG, gamma: 0.4 });
  }
  // Hold still, as a user does when they aim at something.
  for (let i = 0; i < 120; i++) filter.update(home);

  const settled = boresightAltAz(filter.current);
  const err = Math.hypot(settled.altitude - truth.altitude, settled.azimuth - truth.azimuth);
  const ok = err < 1e-3;
  if (!ok) failures++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  smoothed attitude reconverges after violent motion (residual ${err.toFixed(8)} deg)`
  );
}

// --- iOS / CoreMotion convention -------------------------------------------
// expo-sensors forwards raw CoreMotion on iOS in an NWU reference frame
// (+X magnetic North, +Y West, +Z Up), NOT the W3C ENU frame Android reports.
// At CoreMotion identity the device's RIGHT edge points north and the screen
// faces up, which is a different physical pose than W3C identity — so these
// vectors are genuinely different numbers describing the same poses.
{
  const IOS = { convention: 'ios-coremotion-nwu' as const };
  const iosCases: Case[] = [
    {
      // CoreMotion identity: flat, screen up, RIGHT edge of the phone toward
      // north. Camera stares at the table either way.
      pose: '[iOS] flat, screen up, right edge toward North',
      rotation: { alpha: 0, beta: 0, gamma: 0 },
      expect: { altitude: -90, azimuth: 0 },
    },
    {
      // Upright aiming north needs yaw = -90: rotating the device so its X axis
      // moves from north round to east is a negative turn about up.
      pose: '[iOS] upright, rear camera at the northern horizon',
      rotation: { alpha: -90 * DEG, beta: 90 * DEG, gamma: 0 },
      expect: { altitude: 0, azimuth: 0 },
    },
    {
      // yaw = 0 leaves the phone's RIGHT edge on north; tilting up about that
      // edge swings the rear camera to face WEST. Worth stating explicitly —
      // guessing east here is the natural mistake, and this vector catches it.
      pose: '[iOS] upright at yaw 0, rear camera faces West',
      rotation: { alpha: 0, beta: 90 * DEG, gamma: 0 },
      expect: { altitude: 0, azimuth: 270 },
    },
    {
      // Full circle for the record: yaw -90 -> North, 0 -> West, +90 -> South,
      // 180 -> East. Azimuth runs BACKWARDS against yaw, because CoreMotion yaw
      // is counterclockwise about up while compass azimuth is clockwise.
      pose: '[iOS] upright, rear camera at the eastern horizon',
      rotation: { alpha: 180 * DEG, beta: 90 * DEG, gamma: 0 },
      expect: { altitude: 0, azimuth: 90 },
    },
    {
      pose: '[iOS] screen down, rear camera at the zenith',
      rotation: { alpha: -90 * DEG, beta: 180 * DEG, gamma: 0 },
      expect: { altitude: 90, azimuth: 0 },
    },
    {
      pose: '[iOS] tilted 45 up toward North',
      rotation: { alpha: -90 * DEG, beta: 135 * DEG, gamma: 0 },
      expect: { altitude: 45, azimuth: 0 },
    },
  ];

  for (const c of iosCases) {
    const got = boresightAltAz(cameraQuaternion(c.rotation, IOS));
    const altOk = Math.abs(got.altitude - c.expect.altitude) < 1e-4;
    const azOk =
      !azimuthMatters(c.expect.altitude) || angleDiff(got.azimuth, c.expect.azimuth) < 1e-4;
    const ok = altOk && azOk;
    if (!ok) failures++;
    const azText = azimuthMatters(c.expect.altitude)
      ? `az ${got.azimuth.toFixed(2)} (want ${c.expect.azimuth})`
      : 'az n/a at pole';
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  ${c.pose}
      alt ${got.altitude.toFixed(2)} (want ${c.expect.altitude}), ${azText}`
    );
  }

  // The two conventions must NOT agree — if they did, the platform split would
  // be pointless and this whole fix would be a no-op.
  const sample = { alpha: 0.4, beta: 1.2, gamma: -0.3 };
  const w3c = boresightAltAz(cameraQuaternion(sample));
  const ios = boresightAltAz(cameraQuaternion(sample, IOS));
  const differs = angleDiff(w3c.azimuth, ios.azimuth) > 1;
  if (!differs) failures++;
  console.log(
    `${differs ? 'PASS' : 'FAIL'}  the two conventions genuinely differ for identical inputs ` +
      `(az ${w3c.azimuth.toFixed(2)} vs ${ios.azimuth.toFixed(2)} — a 90 deg sky error if confused)`
  );
}

// --- Gravity probe: measuring what Apple never documented --------------------
// The Euler composition order behind CMAttitude is not in Apple's docs, so we
// resolve it at runtime against gravity instead of assuming. These checks prove
// the probe can actually tell the orders apart: we synthesise samples from a
// KNOWN order, hand them over, and require it to recover that order.
{
  // Given a rotation and an order, the device-frame gravity that a real handset
  // in that pose would report: rotate world-down back into the device frame.
  const syntheticGravity = (
    rot: DeviceRotation,
    conv: 'w3c-enu' | 'ios-coremotion-nwu',
    order: 'ZXY' | 'YXZ'
  ) => {
    const q = deviceQuaternion(rot, conv, new THREE.Quaternion(), order);
    const v = new THREE.Vector3(0, 0, -1).applyQuaternion(q.clone().invert());
    return { x: v.x * 9.81, y: v.y * 9.81, z: v.z * 9.81 };
  };

  // Poses with genuine tilt in BOTH pitch and roll — the region where the two
  // orders actually diverge.
  const poses: DeviceRotation[] = [
    { alpha: 0.3, beta: 1.0, gamma: 0.5 },
    { alpha: 1.4, beta: 0.7, gamma: -0.6 },
    { alpha: -2.1, beta: 1.9, gamma: 0.9 },
    { alpha: 0.9, beta: 2.4, gamma: -1.1 },
    { alpha: 2.8, beta: 1.2, gamma: 0.4 },
  ];

  for (const conv of ['w3c-enu', 'ios-coremotion-nwu'] as const) {
    for (const truth of ['ZXY', 'YXZ'] as const) {
      const samples = poses.map((rotation) => ({
        rotation,
        gravity: syntheticGravity(rotation, conv, truth),
      }));
      const v = resolveConvention(samples, conv);
      const ok = v.order === truth && v.gravitySign === 1 && v.confident;
      if (!ok) failures++;
      console.log(
        `${ok ? 'PASS' : 'FAIL'}  probe recovers ${truth} order under ${conv}
` +
          `      picked ${v.order} sign ${v.gravitySign >= 0 ? '+' : '-'}, ` +
          `residual ${v.residual.toFixed(4)} deg vs runner-up ${v.runnerUp.toFixed(2)} deg, ` +
          `confident=${v.confident}`
      );
    }
  }

  // Inverted gravity sign (the Android accelerometer convention) must also be
  // recovered, not mistaken for a different Euler order.
  {
    const samples = poses.map((rotation) => {
      const g = syntheticGravity(rotation, 'w3c-enu', 'ZXY');
      return { rotation, gravity: { x: -g.x, y: -g.y, z: -g.z } };
    });
    const v = resolveConvention(samples, 'w3c-enu');
    const ok = v.order === 'ZXY' && v.gravitySign === -1 && v.confident;
    if (!ok) failures++;
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  probe recovers a flipped gravity sign without confusing it for an order change ` +
        `(picked ${v.order}, sign ${v.gravitySign})`
    );
  }

  // A phone lying flat cannot distinguish the orders. The probe MUST report low
  // confidence rather than picking a winner — silently guessing here is how you
  // ship a sky that is wrong only for users who calibrated on a table.
  {
    const flat: DeviceRotation[] = [
      { alpha: 0.2, beta: 0, gamma: 0 },
      { alpha: 1.1, beta: 0, gamma: 0 },
      { alpha: 2.5, beta: 0, gamma: 0 },
    ];
    const samples = flat.map((rotation) => ({
      rotation,
      gravity: syntheticGravity(rotation, 'w3c-enu', 'ZXY'),
    }));
    const v = resolveConvention(samples, 'w3c-enu');
    const ok = !v.confident;
    if (!ok) failures++;
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  probe refuses to commit on an untilted phone ` +
        `(residual ${v.residual.toFixed(3)} vs runner-up ${v.runnerUp.toFixed(3)}, confident=${v.confident})`
    );
  }
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) FAILED.`);
if (failures > 0) process.exitCode = 1;
