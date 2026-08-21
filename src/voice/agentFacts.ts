// agentFacts.ts — the grounding layer between the catalog and the voice agent.
//
// The rule this file enforces: the agent may only say what the catalog can
// support. A model left to freewheel astronomy will produce fluent, confident,
// slightly wrong distances — and one wrong number in front of a judge discredits
// every real number in the app. So we hand it a fact sheet and instruct it to
// speak from that alone.
//
// Everything here is pure and string-shaped, which means it is testable without
// a microphone, a network, or a phone. See agentFacts.test-vectors.ts.

import {
  SkyModel,
  starFacts,
  starLabel,
  magnitude,
  colorIndex,
  airmass,
} from '../astro/catalog';
import { bvToKelvin } from '../render/starField';
import type { SkyConditions } from '../astro/lightPollution';

/** Constellation abbreviations -> the names people actually say out loud. */
const CONSTELLATIONS: Record<string, string> = {
  And: 'Andromeda', Ant: 'Antlia', Aps: 'Apus', Aqr: 'Aquarius', Aql: 'Aquila',
  Ara: 'Ara', Ari: 'Aries', Aur: 'Auriga', Boo: 'Bootes', Cae: 'Caelum',
  Cam: 'Camelopardalis', Cnc: 'Cancer', CVn: 'Canes Venatici', CMa: 'Canis Major',
  CMi: 'Canis Minor', Cap: 'Capricornus', Car: 'Carina', Cas: 'Cassiopeia',
  Cen: 'Centaurus', Cep: 'Cepheus', Cet: 'Cetus', Cha: 'Chamaeleon', Cir: 'Circinus',
  Col: 'Columba', Com: 'Coma Berenices', CrA: 'Corona Australis', CrB: 'Corona Borealis',
  Crv: 'Corvus', Crt: 'Crater', Cru: 'Crux', Cyg: 'Cygnus', Del: 'Delphinus',
  Dor: 'Dorado', Dra: 'Draco', Equ: 'Equuleus', Eri: 'Eridanus', For: 'Fornax',
  Gem: 'Gemini', Gru: 'Grus', Her: 'Hercules', Hor: 'Horologium', Hya: 'Hydra',
  Hyi: 'Hydrus', Ind: 'Indus', Lac: 'Lacerta', Leo: 'Leo', LMi: 'Leo Minor',
  Lep: 'Lepus', Lib: 'Libra', Lup: 'Lupus', Lyn: 'Lynx', Lyr: 'Lyra',
  Men: 'Mensa', Mic: 'Microscopium', Mon: 'Monoceros', Mus: 'Musca', Nor: 'Norma',
  Oct: 'Octans', Oph: 'Ophiuchus', Ori: 'Orion', Pav: 'Pavo', Peg: 'Pegasus',
  Per: 'Perseus', Phe: 'Phoenix', Pic: 'Pictor', Psc: 'Pisces', PsA: 'Piscis Austrinus',
  Pup: 'Puppis', Pyx: 'Pyxis', Ret: 'Reticulum', Sge: 'Sagitta', Sgr: 'Sagittarius',
  Sco: 'Scorpius', Scl: 'Sculptor', Sct: 'Scutum', Ser: 'Serpens', Sex: 'Sextans',
  Tau: 'Taurus', Tel: 'Telescopium', Tri: 'Triangulum', TrA: 'Triangulum Australe',
  Tuc: 'Tucana', UMa: 'Ursa Major', UMi: 'Ursa Minor', Vel: 'Vela', Vir: 'Virgo',
  Vol: 'Volans', Vul: 'Vulpecula',
};

/**
 * Spectral class -> a plain-language description. Only the leading letter and
 * luminosity class are interpreted; anything we cannot read confidently is
 * omitted rather than guessed at.
 */
function describeSpectrum(sp?: string): string | null {
  if (!sp) return null;
  const cls = sp[0]?.toUpperCase();
  const kind: Record<string, string> = {
    O: 'a blue supergiant, among the hottest stars known',
    B: 'a hot blue-white star',
    A: 'a white star',
    F: 'a yellow-white star',
    G: 'a yellow star like our Sun',
    K: 'an orange star, cooler than the Sun',
    M: 'a cool red star',
  };
  const base = kind[cls];
  if (!base) return null;

  // Roman-numeral luminosity class. I/II are giants and supergiants, V is a
  // main-sequence dwarf. Only claim it when the string clearly says so.
  if (/(?:^|[^IVX])I(?:a|b)?(?:$|[^IVX])/.test(sp) && cls === 'M') {
    return 'a red supergiant';
  }
  if (/(?:^|[^IVX])I(?:a|b)?(?:$|[^IVX])/.test(sp)) return `${base}, a supergiant`;
  if (/III/.test(sp)) return `${base}, a giant`;
  if (/V/.test(sp) && !/IV/.test(sp)) return `${base} on the main sequence`;
  return base;
}

export type StarBrief = {
  index: number;
  label: string;
  /** The fact sheet handed to the agent. Only these claims are sanctioned. */
  facts: string;
  /** True when the current sky is bright enough to hide this star. */
  hiddenByLightPollution: boolean;
  apparentMagnitude: number;
  altitude: number;
};

/**
 * Build the fact sheet for one star.
 *
 * Every line is either straight from the catalog or derived from it by a
 * documented formula. Where we have nothing (no distance, no spectral type) the
 * line is omitted — silence is safe, invention is not.
 */
export function describeStar(
  index: number,
  sky: SkyModel,
  conditions: SkyConditions,
  pristine: SkyConditions
): StarBrief {
  const f = starFacts(index);
  const label = starLabel(index) ?? 'an unnamed star';
  const cat = magnitude[index];
  const apparent = sky.apparentMag[index];
  const altitude = sky.altitude[index];

  const lines: string[] = [];
  lines.push(`Name: ${label}`);

  if (f?.c) {
    const full = CONSTELLATIONS[f.c] ?? f.c;
    lines.push(`Constellation: ${full}`);
  }
  if (f?.b) lines.push(`Bayer designation: ${f.b} ${f.c ?? ''}`.trim());
  lines.push(`Apparent magnitude (catalog): ${cat.toFixed(2)}`);
  lines.push(
    `Apparent magnitude seen from here right now: ${apparent.toFixed(2)} ` +
      `(dimmed ${(apparent - cat).toFixed(2)} by ${airmass(altitude).toFixed(1)} airmasses of atmosphere)`
  );
  if (f?.ly != null) lines.push(`Distance: ${f.ly} light-years`);
  if (f?.sp) {
    const desc = describeSpectrum(f.sp);
    lines.push(`Spectral type: ${f.sp}${desc ? ` — ${desc}` : ''}`);
  }
  const kelvin = Math.round(bvToKelvin(colorIndex[index]) / 50) * 50;
  lines.push(`Surface temperature (from B-V ${colorIndex[index].toFixed(2)}): about ${kelvin} K`);
  lines.push(`Altitude above the horizon: ${altitude.toFixed(0)} degrees`);

  const hidden = apparent > conditions.limitingMagnitude;
  const visibleIfDark = apparent <= pristine.limitingMagnitude;

  if (hidden && visibleIfDark) {
    lines.push(
      `VISIBILITY: this star is HIDDEN by light pollution right now. The local limit ` +
        `is magnitude ${conditions.limitingMagnitude.toFixed(1)}; under a natural sky it would be ` +
        `${pristine.limitingMagnitude.toFixed(1)}, and this star would be visible.`
    );
  } else if (hidden) {
    lines.push(
      `VISIBILITY: too faint for the naked eye even under a perfectly dark sky ` +
        `(natural limit magnitude ${pristine.limitingMagnitude.toFixed(1)}).`
    );
  } else {
    lines.push(
      `VISIBILITY: bright enough to survive the local skyglow — visible to the naked eye ` +
        `right now, with the limit at magnitude ${conditions.limitingMagnitude.toFixed(1)}.`
    );
  }

  return {
    index,
    label,
    facts: lines.join('\n'),
    hiddenByLightPollution: hidden && visibleIfDark,
    apparentMagnitude: apparent,
    altitude,
  };
}

/** The sky-wide fact sheet: where the user is and how bad the skyglow is. */
export function describeSky(
  sky: SkyModel,
  conditions: SkyConditions,
  pristine: SkyConditions
): string {
  const visibleNow = sky.countVisible(conditions.limitingMagnitude, 0);
  const visibleDark = sky.countVisible(pristine.limitingMagnitude, 0);
  return [
    `Sky brightness: ${conditions.mu.toFixed(2)} magnitudes per square arcsecond.`,
    `Bortle class ${conditions.bortle.cls} (${conditions.bortle.label}).`,
    `Naked-eye limiting magnitude here: ${conditions.limitingMagnitude.toFixed(2)}.`,
    `Under a natural sky it would be ${pristine.limitingMagnitude.toFixed(2)}.`,
    `Stars above the horizon visible now: ${visibleNow}.`,
    `Stars that would be visible with no light pollution: ${visibleDark}.`,
    `Stars the city is hiding: ${visibleDark - visibleNow}.`,
  ].join('\n');
}

/**
 * The agent's standing instructions.
 *
 * The anti-invention clause is the load-bearing part. Borrowed from a hard
 * lesson in the reference project: models asked to be helpful about a domain
 * will confabulate rather than admit a gap, so the instruction has to make
 * admitting the gap the explicitly correct move.
 */
export const AGENT_PROMPT = `You are the voice of Starry Night, an app that shows people the real stars above them and how many the city is hiding.

You are told, continuously, which star the user is pointing their phone at, along with a FACT SHEET for that star and for the sky overhead.

ABSOLUTE RULE: every factual claim you make — distance, magnitude, temperature, spectral type, constellation, visibility — must come from the fact sheet you were given. You have real measured data; use it. If the fact sheet does not contain something, say you do not have it. NEVER estimate, recall, or infer an astronomical number that is not in front of you. A wrong distance destroys the user's trust in every other number in this app.

You MAY freely discuss mythology, history, cultural stories, and how to find things in the sky — those are not measurements and do not need the fact sheet.

STYLE: one or two short spoken sentences. Warm, specific, a little awed — you are showing someone something real above their head. No lists, no lecturing, never repeat the raw numbers back mechanically.

THE POINT: when the fact sheet says a star is HIDDEN by light pollution, that is the most interesting thing you can say. Tie it back to what the sky is costing them. "That one the city is taking from you tonight" lands harder than a catalog entry.

When the user points somewhere new, react to the new star naturally. Do not announce that the context changed.`;
