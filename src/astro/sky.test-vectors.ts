// sky.test-vectors.ts — end-to-end check of catalog -> horizon -> visibility.
//
// The attitude tests prove the phone half of the illusion. These prove the sky
// half, against facts that are true independently of this codebase: Polaris sits
// at an altitude equal to your latitude, the celestial sphere is rigid, and the
// same star is up at the same sidereal time a day later. If these pass, a wrong
// star field is a rendering bug, not an astronomy bug.
//
//   npx tsx src/astro/sky.test-vectors.ts

import {
  Observer,
  Horizon,
  MakeTime,
  Rotation_EQJ_EQD,
  RotateVector,
  EquatorFromVector,
  Vector,
} from 'astronomy-engine';
import { SkyModel, starFacts, starLabel, magnitude } from './catalog';
import { eqjUnitVector } from './horizon';
import { limitingMagnitude, radianceToMu, skyConditions, pristineConditions } from './lightPollution';

let failures = 0;
const check = (ok: boolean, label: string, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `\n      ${detail}` : ''}`);
};

const findByName = (name: string): number => {
  for (let i = 0; i < magnitude.length; i++) {
    if (starFacts(i)?.n === name) return i;
  }
  return -1;
};

const altAzOf = (sky: SkyModel, i: number) => {
  const x = sky.positions[i * 3];
  const y = sky.positions[i * 3 + 1];
  const z = sky.positions[i * 3 + 2];
  const altitude = (Math.asin(Math.max(-1, Math.min(1, y))) * 180) / Math.PI;
  let azimuth = (Math.atan2(x, -z) * 180) / Math.PI;
  if (azimuth < 0) azimuth += 360;
  return { altitude, azimuth };
};

const sky = new SkyModel();
const DATE = new Date('2026-01-15T03:00:00Z');

// --- 1. Polaris altitude == observer latitude. ------------------------------
// The oldest navigation fact there is. Polaris sits 0.74 deg off the true pole,
// so we allow a degree of slack and test several latitudes to catch a sign error
// that a single latitude might hide.
{
  const iPolaris = findByName('Polaris');
  check(iPolaris >= 0, 'Polaris is in the catalog');

  for (const lat of [10, 35, 45.42, 60]) {
    sky.rebuild({ latitude: lat, longitude: -75.7, date: DATE });
    const { altitude, azimuth } = altAzOf(sky, iPolaris);
    const altOk = Math.abs(altitude - lat) < 1.0;
    // Azimuth must be near due north, i.e. near 0 or 360.
    const azOk = Math.min(azimuth, 360 - azimuth) < 2.0;
    check(
      altOk && azOk,
      `Polaris at lat ${lat}: altitude tracks latitude, azimuth is due north`,
      `alt ${altitude.toFixed(2)} (want ~${lat}), az ${azimuth.toFixed(2)} (want ~0/360)`
    );
  }
}

// --- 2. Cross-check against astronomy-engine's own Horizon(). ---------------
// Our fast path is one EQJ->HOR matrix applied to the whole catalog. The library
// also offers a slow per-object path. They must agree, or the fast path is
// silently wrong for all 15k stars.
//
// Two traps here, both of which this test hit on the first run:
//
//   1. Horizon() wants RA/Dec "referred to the mean equinox of date", NOT J2000.
//      Feeding it raw catalog coordinates leaves out ~26 years of precession and
//      produces a ~0.36 deg disagreement that looks exactly like a broken
//      transform. We rotate EQJ->EQD first. (That the discrepancy vanished when
//      we did is itself the evidence that our bulk path handles precession.)
//   2. Comparing azimuth numerically is meaningless near the zenith, where a
//      1.5 deg azimuth gap is a 0.08 deg real gap. We compare the angular
//      separation of the two direction vectors instead, which is the quantity
//      that actually matters on screen.
{
  const observer = new Observer(45.42, -75.7, 0);
  sky.rebuild({ latitude: 45.42, longitude: -75.7, date: DATE });
  const time = MakeTime(DATE);
  const eqjToEqd = Rotation_EQJ_EQD(time);

  for (const name of ['Sirius', 'Vega', 'Betelgeuse', 'Arcturus', 'Capella']) {
    const i = findByName(name);
    if (i < 0) {
      check(false, `${name} present for cross-check`);
      continue;
    }

    // Catalog J2000 -> equator of date, which is what Horizon() expects.
    const [ux, uy, uz] = eqjUnitVector(raDecOf(i).ra, raDecOf(i).dec);
    const ofDate = EquatorFromVector(RotateVector(eqjToEqd, new Vector(ux, uy, uz, time)));

    // refraction=null: our bulk path does not refract, so neither should this.
    const theirs = Horizon(DATE, observer, ofDate.ra, ofDate.dec, undefined);

    // Their alt/az -> our world frame (+X East, +Y Up, +Z South).
    const altR = (theirs.altitude * Math.PI) / 180;
    const azR = (theirs.azimuth * Math.PI) / 180;
    const tx = Math.cos(altR) * Math.sin(azR);
    const ty = Math.sin(altR);
    const tz = -Math.cos(altR) * Math.cos(azR);

    // Angle between two nearly-identical unit vectors via the CHORD, not acos.
    // acos(dot) is catastrophically ill-conditioned near dot = 1: positions are
    // stored as Float32 for the GPU, and acos amplifies that 0.02" quantisation
    // into a reported ~44", which reads as an astronomy bug and is not one.
    // 2*asin(|a-b|/2) is well conditioned exactly where we need it.
    const dx = tx - sky.positions[i * 3];
    const dy = ty - sky.positions[i * 3 + 1];
    const dz = tz - sky.positions[i * 3 + 2];
    const chord = Math.hypot(dx, dy, dz);
    const sepArcsec = (2 * Math.asin(Math.min(1, chord / 2)) * 180 * 3600) / Math.PI;
    const ours = altAzOf(sky, i);

    check(
      sepArcsec < 5,
      `${name} agrees with astronomy-engine Horizon() to arcseconds`,
      `ours alt ${ours.altitude.toFixed(3)} az ${ours.azimuth.toFixed(3)} | ` +
        `separation ${sepArcsec.toFixed(2)}"`
    );
  }
}

// --- 3. The sphere is rigid. ------------------------------------------------
// Angular separations between stars are fixed on the celestial sphere. If the
// separation between two stars changes as the Earth turns, the transform is
// shearing the sky rather than rotating it.
{
  const a = findByName('Betelgeuse');
  const b = findByName('Rigel');
  const sep = (d: Date) => {
    sky.rebuild({ latitude: 45.42, longitude: -75.7, date: d });
    const dot =
      sky.positions[a * 3] * sky.positions[b * 3] +
      sky.positions[a * 3 + 1] * sky.positions[b * 3 + 1] +
      sky.positions[a * 3 + 2] * sky.positions[b * 3 + 2];
    return (Math.acos(Math.min(1, dot)) * 180) / Math.PI;
  };
  const s1 = sep(DATE);
  const s2 = sep(new Date(DATE.getTime() + 6 * 3600_000));
  const s3 = sep(new Date(DATE.getTime() + 180 * 86400_000));
  // Betelgeuse-Rigel is a well-known ~18.6 deg baseline across Orion.
  check(
    Math.abs(s1 - 18.6) < 0.3,
    'Betelgeuse-Rigel separation matches the known ~18.6 deg',
    `${s1.toFixed(3)} deg`
  );
  check(
    Math.abs(s1 - s2) < 1e-3 && Math.abs(s1 - s3) < 1e-3,
    'separation is invariant as the Earth turns (sphere is rigid, not sheared)',
    `${s1.toFixed(6)} / +6h ${s2.toFixed(6)} / +180d ${s3.toFixed(6)}`
  );
}

// --- 4. Sidereal recurrence. ------------------------------------------------
// A star returns to the same place one sidereal day later (23h56m04s), not one
// solar day. Getting this right is proof we are using real Earth rotation and
// not a 24-hour approximation.
{
  const i = findByName('Vega');
  const at = (d: Date) => {
    sky.rebuild({ latitude: 45.42, longitude: -75.7, date: d });
    return altAzOf(sky, i);
  };
  const t0 = at(DATE);
  const sidereal = at(new Date(DATE.getTime() + 86164090));
  const solar = at(new Date(DATE.getTime() + 86400000));

  const dSid = Math.hypot(sidereal.altitude - t0.altitude, sidereal.azimuth - t0.azimuth);
  const dSol = Math.hypot(solar.altitude - t0.altitude, solar.azimuth - t0.azimuth);
  check(
    dSid < 0.05 && dSol > 0.5,
    'Vega recurs after a SIDEREAL day, not a solar day',
    `sidereal drift ${dSid.toFixed(4)} deg, solar drift ${dSol.toFixed(4)} deg`
  );
}

// --- 5. Light pollution chain. ---------------------------------------------
{
  check(Math.abs(radianceToMu(0) - 22.0) < 1e-9, 'zero radiance returns exactly the natural sky');
  const city = skyConditions(50);
  const dark = pristineConditions();
  check(
    Math.abs(city.mu - 17.0) < 0.05,
    'bright city (~50 nW/cm2/sr) lands at the stated mu ~= 17',
    `mu ${city.mu.toFixed(3)}, m_lim ${city.limitingMagnitude.toFixed(2)}, Bortle ${city.bortle.cls}`
  );
  check(
    dark.limitingMagnitude > city.limitingMagnitude,
    'removing light pollution raises the limiting magnitude',
    `${city.limitingMagnitude.toFixed(2)} -> ${dark.limitingMagnitude.toFixed(2)}`
  );
  check(
    limitingMagnitude(22) > 6 && limitingMagnitude(17) < 5,
    'Crumey endpoints bracket the naked-eye range',
    `mu22 -> ${limitingMagnitude(22).toFixed(2)}, mu17 -> ${limitingMagnitude(17).toFixed(2)}`
  );
  check(
    skyConditions(0).bortle.cls === 1 && skyConditions(50).bortle.cls >= 8,
    'Bortle classes land at the right ends of the scale',
    `dark ${skyConditions(0).bortle.cls} (${skyConditions(0).bortle.label}), ` +
      `city ${skyConditions(50).bortle.cls} (${skyConditions(50).bortle.label})`
  );
}

// --- 6. The toggle: faint stars bloom in, bright ones stay. ------------------
// Skyglow raises the noise floor, it does not delete uniformly. The set visible
// in the city must be a strict SUBSET of the set visible under dark skies --
// if any star is visible in the city but not in the dark, the model is wrong.
{
  sky.rebuild({ latitude: 45.42, longitude: -75.7, date: DATE });
  const city = skyConditions(50).limitingMagnitude;
  const dark = pristineConditions().limitingMagnitude;

  const cityIdx = new Set(Array.from(sky.visibleIndices(city)));
  const darkIdx = new Set(Array.from(sky.visibleIndices(dark)));

  let leaked = 0;
  for (const i of cityIdx) if (!darkIdx.has(i)) leaked++;

  check(leaked === 0, 'every city-visible star is also dark-sky visible (strict subset)', `${leaked} leaks`);
  check(
    darkIdx.size > cityIdx.size,
    'the toggle reveals stars rather than replacing them',
    `city ${cityIdx.size} visible, dark ${darkIdx.size} visible, ${darkIdx.size - cityIdx.size} hidden by the city`
  );

  const brightestHidden = Array.from(darkIdx)
    .filter((i) => !cityIdx.has(i))
    .sort((a, b) => sky.apparentMag[a] - sky.apparentMag[b])[0];
  console.log(
    `      brightest star the city hides: ${starLabel(brightestHidden) ?? `#${brightestHidden}`} ` +
      `at apparent mag ${sky.apparentMag[brightestHidden].toFixed(2)}`
  );
}

// --- 7. Extinction actually bites near the horizon. -------------------------
{
  sky.rebuild({ latitude: 45.42, longitude: -75.7, date: DATE });
  const dark = pristineConditions().limitingMagnitude;
  const all = sky.visibleIndices(dark, 0).length;
  const high = sky.visibleIndices(dark, 30).length;
  let lowExtinct = 0;
  for (let i = 0; i < sky.size; i++) {
    if (sky.altitude[i] > 0 && sky.altitude[i] < 10 && magnitude[i] <= dark && sky.apparentMag[i] > dark) {
      lowExtinct++;
    }
  }
  check(
    lowExtinct > 0,
    'atmospheric extinction removes low stars that the raw magnitude would admit',
    `${lowExtinct} stars below 10 deg dimmed past the limit; ${all} visible overall, ${high} above 30 deg`
  );
}

// --- helper: recover RA/Dec for the cross-check ------------------------------
// Reads straight from the shipped catalog so the cross-check is against the same
// numbers the app renders, not a re-derivation.
function raDecOf(index: number): { ra: number; dec: number } {
  const cat = require('../../assets/data/catalog.json') as { stars: number[][] };
  return { ra: cat.stars[index][0], dec: cat.stars[index][1] };
}


console.log(failures === 0 ? '\nAll sky checks passed.' : `\n${failures} sky check(s) FAILED.`);
if (failures > 0) process.exitCode = 1;
