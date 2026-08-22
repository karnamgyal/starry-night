"""Shared data contracts between pipeline/ (writer) and web/ (reader).

Mirrors web/lib/schemas.ts — keep the two in sync by hand. Every pipeline step
must validate its JSON through these models before writing into
web/public/data/. The site re-validates through zod so contract mismatches
fail at build time (SPEC section 5).
"""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

OBSERVED_YEAR_START = 2013  # drop partial EOG 2012 (Apr–Dec only)
OBSERVED_YEAR_END = 2024
PROJECTED_YEAR_START = 2025
PROJECTED_YEAR_END = 2030

TIER_MIN = 1  # 1 = worst
TIER_MAX = 5
BORTLE_MIN = 1
BORTLE_MAX = 9

FixtureLabel = Literal["shielded", "partial", "unshielded"]

# [lng, lat]
LngLat = tuple[float, float]
# [west, south, east, north]
Bbox = tuple[float, float, float, float]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _check_year_keys(values: dict[str, float], start: int, end: int) -> dict[str, float]:
    for key in values:
        if not (key.isdigit() and start <= int(key) <= end):
            raise ValueError(f"year key {key!r} must be within {start}..{end}")
    return values


# -- cities.json --------------------------------------------------------------


class City(StrictModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    center: LngLat
    bbox: Bbox


# -- cells.geojson (SPEC section 7: 10_grid.py + 20_trend.py) ------------------


class CellProperties(StrictModel):
    id: str = Field(min_length=1)
    severity: float = Field(ge=0)  # artificial/natural sky-brightness ratio
    tier: int = Field(ge=TIER_MIN, le=TIER_MAX)  # 1 = worst (quantiles)
    rank: int = Field(ge=1)
    bortle: int = Field(ge=BORTLE_MIN, le=BORTLE_MAX)
    stars_visible: int = Field(ge=0)
    center: LngLat
    # Added by 20_trend.py — optional so 10_grid.py output alone validates.
    growth_pct_yr: Optional[float] = None
    years: Optional[dict[str, float]] = None
    proj: Optional[dict[str, float]] = None

    @field_validator("years")
    @classmethod
    def _years_in_range(cls, v):
        return None if v is None else _check_year_keys(v, OBSERVED_YEAR_START, OBSERVED_YEAR_END)

    @field_validator("proj")
    @classmethod
    def _proj_in_range(cls, v):
        return None if v is None else _check_year_keys(v, PROJECTED_YEAR_START, PROJECTED_YEAR_END)


class PolygonGeometry(StrictModel):
    type: Literal["Polygon"]
    coordinates: list[list[LngLat]]


class CellFeature(StrictModel):
    type: Literal["Feature"]
    geometry: PolygonGeometry
    properties: CellProperties


class CellsGeoJSON(StrictModel):
    type: Literal["FeatureCollection"]
    features: list[CellFeature]


# -- top.json (SPEC section 7: top 10 zone ids with summary) -------------------


class ZoneSummary(StrictModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    rank: int = Field(ge=1)
    tier: int = Field(ge=TIER_MIN, le=TIER_MAX)
    severity: float = Field(ge=0)
    bortle: int = Field(ge=BORTLE_MIN, le=BORTLE_MAX)
    stars_visible: int = Field(ge=0)
    center: LngLat
    growth_pct_yr: Optional[float] = None


# -- zones/<id>/fixtures.json (SPEC section 7: 40_classify.py) -----------------


class FixtureCounts(StrictModel):
    shielded: int = Field(ge=0)
    partial: int = Field(ge=0)
    unshielded: int = Field(ge=0)


class PerImagePrediction(StrictModel):
    file: str = Field(min_length=1)
    label: FixtureLabel
    confidence: float = Field(ge=0, le=1)


class Fixtures(StrictModel):
    n_images: int = Field(ge=0)
    counts: FixtureCounts
    pct_unshielded: float = Field(ge=0, le=1)
    per_image: list[PerImagePrediction]


# -- zones/<id>/savings.json (SPEC section 9: all intermediate terms) ----------


class Savings(StrictModel):
    fixtures_est: float = Field(ge=0)
    unshielded_est: float = Field(ge=0)
    wasted_kwh_yr: float = Field(ge=0)
    dollars_yr: float = Field(ge=0)
    co2_t_yr: float = Field(ge=0)
    retrofit_cost: float = Field(ge=0)
    payback_years: float = Field(ge=0)
    stars_before: int = Field(ge=0)
    stars_after: int = Field(ge=0)


# -- zones/<id>/diagnosis.json (SPEC section 7: 60_diagnose.py) ----------------


class Diagnosis(StrictModel):
    headline: str = Field(min_length=1)
    cause: str = Field(min_length=1)
    fix: str = Field(min_length=1)
    caveat: str = Field(min_length=1)


# -- Zone (assembled by the site's loadZone(), not a file on disk) -------------
# Media fields are optional: the panel hides what's missing (SPEC section 5).


class ZoneMedia(StrictModel):
    streetview: list[str]
    before: Optional[str] = None
    after: Optional[str] = None
    timelapse: Optional[str] = None


class Zone(StrictModel):
    summary: ZoneSummary
    fixtures: Fixtures
    savings: Savings
    diagnosis: Diagnosis
    media: ZoneMedia
