"""NASA VIIRS Black Marble → Duriscoe 2018 sky-glow pipeline.

This package is independent of the Expo app. It does not modify anything
under ``src/``.
"""

from .duriscoe import (
    ALR_CALIBRATION_C,
    NATURAL_ASL_UCD_M2,
    NATURAL_ZL_UCD_M2,
    RADIUS_OF_INFLUENCE_KM,
    SkyGlowResult,
    alr_from_radiance_grid,
    duriscoe_alpha,
    skyglow_from_radiance_grid,
)
from .nasa_black_marble import (
    ViirsRadianceGrid,
    get_viirs_radiance,
    tile_id,
)


def __getattr__(name: str):
    if name == "skyglow_at":
        from .pipeline import skyglow_at

        return skyglow_at
    raise AttributeError(name)

__all__ = [
    "ALR_CALIBRATION_C",
    "NATURAL_ASL_UCD_M2",
    "NATURAL_ZL_UCD_M2",
    "RADIUS_OF_INFLUENCE_KM",
    "SkyGlowResult",
    "ViirsRadianceGrid",
    "alr_from_radiance_grid",
    "duriscoe_alpha",
    "get_viirs_radiance",
    "skyglow_at",
    "skyglow_from_radiance_grid",
    "tile_id",
]
