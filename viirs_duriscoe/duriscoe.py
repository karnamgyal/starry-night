"""Duriscoe et al. (2018) all-sky artificial sky-glow model.

Paper
-----
Duriscoe, D.M., Anderson, S.J., Luginbuhl, C.B., Baugh, K.E. (2018).
"A simplified model of all-sky artificial sky glow derived from VIIRS
Day/Night Band data." JQSRT 214:133–145.
doi:10.1016/j.jqsrt.2018.04.028

What the paper actually uses
----------------------------
Input: NOAA Earth Observation Group *monthly cloud-free VIIRS DNB
composites*, stray-light corrected, new-moon nights only
(https://www.ngdc.noaa.gov/eog/viirs/download_dnb_composites.html).
Variable: average upward radiance per 15-arcsec cell.
Units: nW cm^-2 sr^-1 (explicitly, including the 0.5 nW cm^-2 sr^-1
noise floor and 0.1 nW cm^-2 sr^-1 instrument noise).

That is **not** VNP46A2 ``DNB_BRDF-Corrected_NTL``. Black Marble is a
daily, lunar-BRDF- and atmosphere-corrected *surface* NTL product in the
same units. See ``prepare_radiance`` for the preprocessing that makes
VNP46A2 usable as a Duriscoe input without pretending the products are
identical.

Equations (paper numbering)
---------------------------
(6)  ALR = ASLa / 250          with 250 μcd m^-2 the natural all-sky mean
(9)  ALR = c * Σ_i r_i d_i^{-α}
(11) α   = 2.3 * (d / 350)^0.28     d in km
     c   = 1 / 562.72               from the forced-origin regression
                                    of 24 NPS CCD sites (Fig. 6)

Naked-eye limiting magnitude is **not** computed inside the model.
Table 3 maps ALR classes to NELM ranges. This module also converts ALR
→ all-sky luminance → V-band μ using the standard Garstang/Cinzano
relation, then optionally applies Crumey's NELM formula — that last
step is ours, not Duriscoe's.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from .nasa_black_marble import PIXEL_DEG, ViirsRadianceGrid

# Paper §2.2.2: background < 0.5 nW cm^-2 sr^-1 set to zero.
# "instrument noise of 0.1 nW cm^-2 sr^-1" and SNR ≥ 5.
NOISE_FLOOR_NW = 0.5

# Paper §2.3 / §3.1: radius of influence.
RADIUS_OF_INFLUENCE_KM = 300.0

# Eq. (11)
ALPHA_SCALE = 2.3
ALPHA_DISTANCE_KM = 350.0
ALPHA_EXPONENT = 0.28

# Eq. (9) / Fig. 6: ALR = Σ(r d^{-α}) / 562.72
#
# TODO(recalibrate-C): C was fit to NOAA EOG monthly cloud-free DNB
# composites, not NASA VNP46A2 DNB_BRDF-Corrected_NTL. Units match
# (nW cm^-2 sr^-1) so the sum is valid; the numeric ALR is approximate
# until C is refit (or we ingest the NOAA monthly product instead).
# Come back before treating ALR as a Duriscoe-calibrated measurement.
ALR_CALIBRATION_C = 562.72

# Eq. (6) and the ZL analogue. Paper §1.1.
NATURAL_ASL_UCD_M2 = 250.0  # all-sky average, μcd m^-2
NATURAL_ZL_UCD_M2 = 171.0  # zenith, μcd m^-2

# Garstang/Cinzano: μ_V = 12.6 − 2.5 log10(B) with B in cd m^-2.
# 171 μcd m^-2 → 22.00 mag arcsec^-2; 250 μcd m^-2 → 21.61 mag arcsec^-2.
MU_FROM_CD_OFFSET = 12.6

# Mean Earth radius for haversine / cell area. Duriscoe Method 1 uses a
# gnomonic plane (radial distortion < 0.07% at 300 km); haversine is at
# least as accurate at that range and needs no projection library.
EARTH_RADIUS_KM = 6371.0

# Crumey (2014) NELM, same F as the existing app. Not in Duriscoe 2018.
CRUMEY_F = 1.8

# Table 3 (NPS + New World Atlas classes).
# (alr_max, class_name, nelm_lo, nelm_hi, bortle)
TABLE3 = (
    (0.33, "Good", 6.8, 7.6, "1–3"),
    (2.0, "Moderate (threatened)", 6.3, 6.7, "4"),
    (10.0, "Poor (for sensitive protected areas)", 5.7, 6.2, "5"),
    (math.inf, "Milky Way invisible", -math.inf, 5.7, "6–9"),
)


@dataclass(frozen=True)
class SkyGlowResult:
    """Duriscoe 2018 products at one observer."""

    alr: float
    asl_artificial_ucd_m2: float
    asl_total_ucd_m2: float
    mu_allsky: float
    nelm_crumey: float
    table3_class: str
    table3_nelm_range: tuple[float, float]
    bortle_class: str
    weighted_sum: float
    n_pixels: int
    n_emitting: int
    radius_km: float
    truncated: bool
    notes: tuple[str, ...]


def duriscoe_alpha(distance_km: np.ndarray | float) -> np.ndarray | float:
    """Eq. (11): α = 2.3 (d / 350)^0.28, d in km.

    Paper range: α(1 km) ≈ 0.45, α(300 km) ≈ 2.20.
    """
    d = np.asarray(distance_km, dtype=np.float64)
    alpha = ALPHA_SCALE * np.power(np.maximum(d, 0.0) / ALPHA_DISTANCE_KM, ALPHA_EXPONENT)
    if np.isscalar(distance_km):
        return float(alpha)
    return alpha


def distance_weight(distance_km: np.ndarray | float) -> np.ndarray | float:
    """d^{-α(d)}. Limit as d → 0 is 1 (α → 0 faster than log d diverges)."""
    d = np.asarray(distance_km, dtype=np.float64)
    out = np.ones_like(d, dtype=np.float64)
    positive = d > 0
    if np.any(positive):
        dp = d[positive]
        alpha = duriscoe_alpha(dp)
        out[positive] = np.power(dp, -alpha)
    if np.isscalar(distance_km):
        return float(out)
    return out


def prepare_radiance(
    radiance: np.ndarray,
    *,
    quality: np.ndarray | None = None,
    noise_floor: float = NOISE_FLOOR_NW,
    require_high_quality: bool = False,
) -> np.ndarray:
    """Map VNP46A2 NTL onto the quantity Duriscoe sums.

    Steps, each from the paper or a documented Black Marble analogue:

    1. Discard non-finite and negative values (VNP46A2 fill = -999.9).
    2. Optionally discard Mandatory_Quality_Flag ≠ 0. Default is to *keep*
       poor-quality retrievals: sky-glow is an integral, and punching holes
       in a city under-predicts ALR more than a noisy pixel over-predicts.
    3. Set r < 0.5 nW cm^-2 sr^-1 to 0  (Duriscoe §2.2.2; Black Marble
       monthly/yearly composites do the same).
    """
    r = np.array(radiance, dtype=np.float64, copy=True)
    r[~np.isfinite(r)] = np.nan
    r[r < 0] = np.nan
    if quality is not None and require_high_quality:
        r = np.where(np.asarray(quality) == 0, r, np.nan)
    below = np.isfinite(r) & (r < noise_floor)
    r[below] = 0.0
    return r


def haversine_km(lat0: float, lon0: float, lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    """Great-circle distance in km from (lat0, lon0) to each grid point."""
    phi1 = math.radians(lat0)
    lam1 = math.radians(lon0)
    phi2 = np.radians(lat)
    lam2 = np.radians(lon)
    dphi = phi2 - phi1
    dlam = lam2 - lam1
    a = np.sin(dphi / 2.0) ** 2 + math.cos(phi1) * np.cos(phi2) * np.sin(dlam / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_KM * np.arcsin(np.minimum(1.0, np.sqrt(a)))


def cell_area_weight(lat: np.ndarray) -> np.ndarray:
    """Relative ground area of a 15-arcsec geographic cell vs the equator.

    Duriscoe Method 1 reprojects the DNB grid to a gnomonic plane so every
    cell is equal-area before the neighborhood sum. On the native lat/lon
    grid a cell's area scales as cos(lat); without this factor a city at
    60° N is counted ~2× too often (more, smaller pixels).
    """
    return np.cos(np.radians(np.asarray(lat, dtype=np.float64)))


def luminance_to_mu(ucd_m2: float) -> float:
    """V-band mag arcsec^-2 from luminance in μcd m^-2."""
    cd = max(ucd_m2, 1e-12) * 1e-6
    return MU_FROM_CD_OFFSET - 2.5 * math.log10(cd)


def crumey_nelm(mu: float, f: float = CRUMEY_F) -> float:
    """Crumey limiting-magnitude relation. Not in Duriscoe 2018."""
    return 0.426 * mu - 2.365 - 2.5 * math.log10(f)


def table3_class(alr: float) -> tuple[str, tuple[float, float], str]:
    for alr_max, name, nelm_lo, nelm_hi, bortle in TABLE3:
        if alr <= alr_max:
            return name, (nelm_lo, nelm_hi), bortle
    name, nelm_lo, nelm_hi, bortle = TABLE3[-1][1:]
    return name, (nelm_lo, nelm_hi), bortle


def alr_from_radiance_grid(
    radiance: np.ndarray,
    grid_lat: np.ndarray,
    grid_lon: np.ndarray,
    lat: float,
    lon: float,
    *,
    quality: np.ndarray | None = None,
    radius_km: float = RADIUS_OF_INFLUENCE_KM,
    apply_area_weight: bool = True,
    require_high_quality: bool = False,
    contribution_scale: float = 1.0,
) -> tuple[float, dict]:
    """Eq. (9) neighborhood sum for one observer.

    Returns ``(alr, diagnostics)``.
    """
    prepared = prepare_radiance(
        radiance, quality=quality, require_high_quality=require_high_quality
    )
    dist = haversine_km(lat, lon, grid_lat, grid_lon)
    in_radius = np.isfinite(prepared) & (dist <= radius_km)
    weights = distance_weight(dist)
    area = cell_area_weight(grid_lat) if apply_area_weight else 1.0
    scale = float(contribution_scale)
    contrib = prepared * weights * area * scale
    contrib = np.where(in_radius, contrib, 0.0)
    weighted_sum = float(np.sum(contrib))
    alr = weighted_sum / ALR_CALIBRATION_C
    emitting = in_radius & (prepared > 0)
    diagnostics = {
        "weighted_sum": weighted_sum,
        "n_pixels": int(np.count_nonzero(in_radius)),
        "n_emitting": int(np.count_nonzero(emitting)),
        "max_distance_km": float(np.nanmax(dist[in_radius])) if np.any(in_radius) else 0.0,
        "radius_km": float(radius_km),
        "contribution_scale": scale,
    }
    return alr, diagnostics


def skyglow_from_radiance_grid(
    grid: ViirsRadianceGrid,
    lat: float | None = None,
    lon: float | None = None,
    *,
    radius_km: float = RADIUS_OF_INFLUENCE_KM,
    apply_area_weight: bool = True,
    require_high_quality: bool = False,
) -> SkyGlowResult:
    """Full Duriscoe product: ALR, all-sky luminance, NELM, Table 3 class."""
    lat = grid.observer_lat if lat is None else lat
    lon = grid.observer_lon if lon is None else lon
    alr, diag = alr_from_radiance_grid(
        grid.radiance,
        grid.grid_lat,
        grid.grid_lon,
        lat,
        lon,
        quality=grid.quality,
        radius_km=radius_km,
        apply_area_weight=apply_area_weight,
        require_high_quality=require_high_quality,
        contribution_scale=getattr(grid, "contribution_scale", 1.0),
    )
    asla = alr * NATURAL_ASL_UCD_M2
    asl_total = asla + NATURAL_ASL_UCD_M2
    mu = luminance_to_mu(asl_total)
    nelm = crumey_nelm(mu)
    klass, nelm_range, bortle = table3_class(alr)
    truncated = diag["max_distance_km"] + 1.0 < min(radius_km, RADIUS_OF_INFLUENCE_KM)
    notes = [
        "ALR = Σ r_i d_i^{-α} / 562.72  (Duriscoe 2018 Eq. 9, Fig. 6).",
        "α = 2.3 (d/350)^0.28 km  (Eq. 11).",
        "r < 0.5 nW cm^-2 sr^-1 zeroed (paper §2.2.2).",
        "NELM from Crumey via all-sky μ; Table 3 class is the paper's own NELM relation.",
    ]
    product = (grid.product or "").upper()
    if "EOG" in product or "VNL" in product:
        notes.append(
            "Input is EOG annual VNL (same family as the NOAA/EOG DNB composites C was fit to)."
        )
    else:
        notes.append(
            "VNP46A2 is BRDF-corrected daily NTL, not the NOAA monthly DNB composite the constant C was fit to."
        )
    if apply_area_weight:
        notes.append("15-arcsec cells weighted by cos(lat) to emulate Duriscoe's equal-area sum.")
    if truncated:
        notes.append(
            f"Grid only spans {diag['max_distance_km']:.0f} km; Duriscoe specifies {RADIUS_OF_INFLUENCE_KM:.0f} km."
        )
    notes.extend(grid.notes)
    return SkyGlowResult(
        alr=alr,
        asl_artificial_ucd_m2=asla,
        asl_total_ucd_m2=asl_total,
        mu_allsky=mu,
        nelm_crumey=nelm,
        table3_class=klass,
        table3_nelm_range=nelm_range,
        bortle_class=bortle,
        weighted_sum=diag["weighted_sum"],
        n_pixels=diag["n_pixels"],
        n_emitting=diag["n_emitting"],
        radius_km=float(radius_km),
        truncated=truncated,
        notes=tuple(notes),
    )
