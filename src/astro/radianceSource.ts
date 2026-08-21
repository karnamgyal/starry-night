// radianceSource.ts — where the VIIRS number comes from.
//
// STATUS: this is the one seam in the project that is not yet fed by real data.
// Everything downstream of it — mu, Crumey, Bortle, the counts, what the agent
// says — is real and tested. This function is the single place a VIIRS raster
// needs to land, and it is deliberately isolated so that swapping it in changes
// nothing else.
//
// THE PLAN (per the design): downsample the VIIRS night-lights composite at
// build time into a global PNG whose pixel values encode radiance, ship it as an
// asset, and sample the pixel at the observer's latitude and longitude. Offline,
// instant, no live API. `scripts/build-viirs.mjs` is where that belongs.
//
// UNTIL THEN: we return a calibrated estimate and mark it as such, so the UI can
// be honest about it and the user can override. What we must never do is return
// a made-up number that presents as measured — the entire credibility of the
// demo rests on the difference.

export type RadianceReading = {
  /** VIIRS upward radiance, nW/cm^2/sr. */
  radiance: number;
  /** How this number was obtained. The UI surfaces this. */
  source: 'viirs' | 'estimate' | 'manual';
  label: string;
};

/**
 * Representative radiance values, used for the manual picker and as the
 * fallback. These are round numbers chosen to sit in the middle of each Bortle
 * band rather than measurements of any particular place.
 */
export const PRESETS: Array<{ key: string; label: string; radiance: number }> = [
  { key: 'inner-city', label: 'Inner city', radiance: 60 },
  { key: 'city', label: 'City', radiance: 25 },
  { key: 'suburban', label: 'Suburban', radiance: 6 },
  { key: 'rural', label: 'Rural', radiance: 1.0 },
  { key: 'dark', label: 'Dark-sky site', radiance: 0.05 },
];

/** Default when we have no raster and the user has not chosen: a typical city. */
const DEFAULT_ESTIMATE = 25;

/**
 * Look up radiance for a location.
 *
 * Once the raster exists this becomes a bilinear sample of the PNG and returns
 * source: 'viirs'. The signature is already async so that swap does not ripple
 * outward into the callers.
 */
export async function radianceAt(
  _latitude: number,
  _longitude: number
): Promise<RadianceReading> {
  // TODO(viirs): sample assets/data/viirs.png once scripts/build-viirs.mjs runs.
  return {
    radiance: DEFAULT_ESTIMATE,
    source: 'estimate',
    label: 'Estimated — no VIIRS raster bundled yet',
  };
}

export function manualReading(radiance: number, label: string): RadianceReading {
  return { radiance, source: 'manual', label };
}
