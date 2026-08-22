// panorama.ts — putting real stars in the right place on a Street View sphere.
//
// The claim this file has to earn: "those are the actual stars above that
// street." So every mapping here is exact geometry, never a fit.
//
// WHY THIS IS EXACT. Google's Street View Static API takes `heading` in TRUE
// COMPASS DEGREES. A panorama stitched from known headings is therefore already
// north-aligned, which means a star's azimuth maps to a pixel column by direct
// formula — no registration, no feature matching, no fudge factor. Get the
// heading wrong and the whole sky is rotated; carry it correctly and the sky is
// right to the pixel.
//
// Note the API returns flat perspective images, NOT equirectangular spheres —
// there is no official endpoint that returns a sphere. So a panorama here is
// several perspective shots reprojected onto one equirectangular canvas.

import type { SkyPoint } from "./sky";

/**
 * An equirectangular panorama: full 360 degrees of azimuth across the width,
 * and `vFovDeg` of altitude across the height, centred on `centerAltDeg`.
 *
 * Only the upper hemisphere is usually captured, because that is where the sky
 * is and each extra Static API call costs quota.
 */
export type Equirect = {
  width: number;
  height: number;
  /** Compass azimuth at the LEFT edge, degrees, true north = 0. */
  leftAzimuthDeg: number;
  /** Altitude at the vertical centre of the image, degrees. */
  centerAltDeg: number;
  /** Total vertical extent, degrees. */
  vFovDeg: number;
};

export type PanoStar = {
  /** Pixel column, 0 = left edge. */
  x: number;
  /** Pixel row, 0 = top. */
  y: number;
  /** Apparent magnitude after extinction — drives size and brightness. */
  apparentMag: number;
  altitude: number;
  rgb: [number, number, number];
  index: number;
};

/** Compass azimuth (degrees, north=0, increasing east) of a sky direction. */
export function azimuthOf(p: SkyPoint): number {
  // The sky frame is +X East, +Y Up, +Z South, so north is -Z.
  const deg = (Math.atan2(p.east, -p.south) * 180) / Math.PI;
  return deg < 0 ? deg + 360 : deg;
}

/**
 * Project sky directions onto an equirectangular panorama.
 *
 * Equirectangular means both axes are LINEAR in angle, which is the whole
 * reason it is the right canvas for this: azimuth maps straight to x, altitude
 * straight to y, with no projection distortion to undo.
 *
 * Stars outside the captured vertical band are dropped rather than clamped —
 * clamping would smear them along the top edge and invent a horizon full of
 * stars that are not there.
 */
export function projectToPanorama(
  sky: SkyPoint[],
  pano: Equirect,
  { limitingMag = Infinity, minAltitude = 0 }: {
    limitingMag?: number;
    minAltitude?: number;
  } = {},
): PanoStar[] {
  const pxPerDegX = pano.width / 360;
  const pxPerDegY = pano.height / pano.vFovDeg;
  const topAlt = pano.centerAltDeg + pano.vFovDeg / 2;
  const bottomAlt = pano.centerAltDeg - pano.vFovDeg / 2;

  const out: PanoStar[] = [];
  for (const star of sky) {
    if (star.altitude < minAltitude) continue;
    if (star.apparentMag > limitingMag) continue;
    if (star.altitude > topAlt || star.altitude < bottomAlt) continue;

    // Azimuth relative to the left edge, wrapped into [0, 360).
    let rel = azimuthOf(star) - pano.leftAzimuthDeg;
    rel = ((rel % 360) + 360) % 360;

    out.push({
      x: rel * pxPerDegX,
      // y grows downward while altitude grows upward.
      y: (topAlt - star.altitude) * pxPerDegY,
      apparentMag: star.apparentMag,
      altitude: star.altitude,
      rgb: star.rgb,
      index: star.index,
    });
  }
  return out;
}

/**
 * Inverse: which sky direction does a pixel look at? Used to decide whether a
 * pixel is sky or building when masking, and to answer "what am I looking at"
 * for a given point on the panorama.
 */
export function directionAtPixel(
  pano: Equirect,
  x: number,
  y: number,
): { azimuth: number; altitude: number } {
  const topAlt = pano.centerAltDeg + pano.vFovDeg / 2;
  const azimuth = (pano.leftAzimuthDeg + (x / pano.width) * 360 + 360) % 360;
  const altitude = topAlt - (y / pano.height) * pano.vFovDeg;
  return { azimuth, altitude };
}

/**
 * Drawn radius in pixels for a star of a given apparent magnitude.
 *
 * Compressed, not linear in flux: the flux ratio between Sirius and a mag-6.5
 * star is about 1500:1, so a physically literal size makes one blinding disc
 * and two thousand invisible ones — and the constellations, which live in the
 * bright stars, stop being readable.
 */
export function starRadiusPx(
  apparentMag: number,
  limitingMag: number,
  scale = 1,
): number {
  const above = Math.max(0, limitingMag - apparentMag);
  return scale * (0.6 + 1.15 * Math.pow(above, 0.7));
}
