"""Unit tests that do not download NASA granules."""

from __future__ import annotations

import unittest

import numpy as np

from viirs_duriscoe.duriscoe import (
    ALR_CALIBRATION_C,
    NATURAL_ASL_UCD_M2,
    NATURAL_ZL_UCD_M2,
    alr_from_radiance_grid,
    crumey_nelm,
    distance_weight,
    duriscoe_alpha,
    luminance_to_mu,
    prepare_radiance,
    table3_class,
)
from viirs_duriscoe.nasa_black_marble import (
    PIXEL_DEG,
    TILE_PIXELS,
    ViirsRadianceGrid,
    _decode_ntl,
    bbox_from_radius,
    tile_id,
    tiles_covering_bbox,
)


class TileGridTests(unittest.TestCase):
    def test_france_h18v04(self):
        t = tile_id(46.0, 2.0)
        self.assertEqual(t.name, "h18v04")
        self.assertAlmostEqual(t.west, 0.0)
        self.assertAlmostEqual(t.east, 10.0)
        self.assertAlmostEqual(t.north, 50.0)
        self.assertAlmostEqual(t.south, 40.0)

    def test_central_us_h08v05(self):
        t = tile_id(35.0, -95.0)
        self.assertEqual(t.name, "h08v05")
        self.assertEqual(t.laads_region(), "[TILE]H08V05")

    def test_tile_pixel_count_matches_15_arcsec(self):
        self.assertEqual(round(10.0 / PIXEL_DEG), TILE_PIXELS)

    def test_bbox_near_tile_corner_returns_neighbors(self):
        # 40 N, 100 W is the NW corner of h08v05 / SE of h07v04, etc.
        tiles = tiles_covering_bbox(39.5, 40.5, -100.5, -99.5)
        names = {t.name for t in tiles}
        self.assertIn("h08v05", names)
        self.assertGreaterEqual(len(names), 2)

    def test_radius_bbox_contains_observer(self):
        south, north, west, east = bbox_from_radius(40.7, -74.0, 50)
        self.assertLess(south, 40.7)
        self.assertGreater(north, 40.7)
        self.assertLess(west, -74.0)
        self.assertGreater(east, -74.0)


class _FakeSDS:
    def __init__(self, array, **attrs):
        self._array = np.asarray(array)
        self.attrs = attrs
        self.dtype = self._array.dtype

    def __array__(self, dtype=None):
        return np.asarray(self._array, dtype=dtype)


class DecodeNtlTests(unittest.TestCase):
    def test_collection2_float_fill(self):
        raw = np.array([[1.2, -999.9], [0.0, 40.5]], dtype=np.float32)
        out = _decode_ntl(
            _FakeSDS(raw, _FillValue=np.float32(-999.9), scale_factor=1.0, add_offset=0.0)
        )
        self.assertTrue(np.isnan(out[0, 1]))
        self.assertAlmostEqual(out[0, 0], 1.2, places=5)
        self.assertAlmostEqual(out[1, 1], 40.5, places=5)

    def test_collection1_uint16_scale(self):
        raw = np.array([[10, 65535], [0, 250]], dtype=np.uint16)
        out = _decode_ntl(
            _FakeSDS(raw, _FillValue=65535, scale_factor=0.1, add_offset=0.0)
        )
        self.assertTrue(np.isnan(out[0, 1]))
        self.assertAlmostEqual(out[0, 0], 1.0, places=5)
        self.assertAlmostEqual(out[1, 1], 25.0, places=5)


class DuriscoeEquationTests(unittest.TestCase):
    def test_alpha_at_1_and_300_km_matches_paper(self):
        # §3.1: "from −0.45 at 1 km to −2.20 at 300 km"
        self.assertAlmostEqual(duriscoe_alpha(1.0), 0.45, places=2)
        self.assertAlmostEqual(duriscoe_alpha(300.0), 2.20, places=2)

    def test_weight_limit_at_zero_is_one(self):
        self.assertAlmostEqual(distance_weight(0.0), 1.0)

    def test_noise_floor_half_nanowatt(self):
        r = np.array([0.0, 0.49, 0.50, 1.2, np.nan, -999.9])
        out = prepare_radiance(r)
        self.assertEqual(out[0], 0.0)
        self.assertEqual(out[1], 0.0)
        self.assertEqual(out[2], 0.50)
        self.assertEqual(out[3], 1.2)
        self.assertTrue(np.isnan(out[4]))
        self.assertTrue(np.isnan(out[5]))

    def test_zenith_natural_luminance_is_about_22_mag(self):
        # Cinzano's rounded 12.6 constant gives 22.02 at 171 μcd m^-2;
        # Duriscoe treats that luminance as the natural zenith reference.
        self.assertAlmostEqual(luminance_to_mu(NATURAL_ZL_UCD_M2), 22.02, places=2)

    def test_allsky_natural_luminance_is_21_61_mag(self):
        self.assertAlmostEqual(luminance_to_mu(NATURAL_ASL_UCD_M2), 21.61, places=2)

    def test_zero_radiance_gives_zero_alr(self):
        lat = np.full((5, 5), 36.0)
        lon = np.full((5, 5), -115.0)
        r = np.zeros((5, 5))
        alr, diag = alr_from_radiance_grid(r, lat, lon, 36.0, -115.0, radius_km=50)
        self.assertEqual(alr, 0.0)
        self.assertEqual(diag["n_emitting"], 0)

    def test_single_pixel_alr_matches_eq9(self):
        lat = np.array([[36.0]])
        lon = np.array([[-115.0]])
        r = np.array([[80.0]])  # well above the 0.5 floor
        alr, diag = alr_from_radiance_grid(
            r, lat, lon, 36.0, -115.0, radius_km=50, apply_area_weight=False
        )
        # observer cell, d ≈ 0 → weight = 1 → ALR = r / C
        self.assertAlmostEqual(alr, 80.0 / ALR_CALIBRATION_C, places=6)
        self.assertEqual(diag["n_emitting"], 1)

    def test_table3_good_class(self):
        name, nelm, bortle = table3_class(0.2)
        self.assertEqual(name, "Good")
        self.assertEqual(bortle, "1–3")
        self.assertEqual(nelm, (6.8, 7.6))

    def test_crumey_dark_sky(self):
        # Natural zenith 22 mag, F=1.8 → m_lim ≈ 6.47
        m = crumey_nelm(22.0)
        self.assertGreater(m, 6.3)
        self.assertLess(m, 6.7)


class AuthTests(unittest.TestCase):
    def test_missing_token_raises(self):
        from unittest.mock import patch

        from viirs_duriscoe.nasa_black_marble import NasaLaadsError, get_viirs_radiance

        with patch.dict("os.environ", {"NASA_LAADS_TOKEN": ""}, clear=False):
            with self.assertRaises(NasaLaadsError):
                get_viirs_radiance(40.0, -74.0, "2024-01-15", token=None)


class LatestDateTests(unittest.TestCase):
    def test_none_and_latest_mean_auto(self):
        from viirs_duriscoe.nasa_black_marble import _is_latest_date

        self.assertTrue(_is_latest_date(None))
        self.assertTrue(_is_latest_date("latest"))
        self.assertTrue(_is_latest_date(""))
        self.assertFalse(_is_latest_date("2025-06-15"))


class UnpackInterfaceTests(unittest.TestCase):
    def test_grid_unpacks_as_requested(self):
        r = np.array([[1.0]])
        la = np.array([[10.0]])
        lo = np.array([[20.0]])
        grid = ViirsRadianceGrid(radiance=r, grid_lat=la, grid_lon=lo, quality=np.array([[0]]))
        a, b, c = grid
        np.testing.assert_array_equal(a, r)
        np.testing.assert_array_equal(b, la)
        np.testing.assert_array_equal(c, lo)


class TorontoGridTests(unittest.TestCase):
    def test_tiers_rank_brightest_first(self):
        from viirs_duriscoe.grid_toronto import cells_from_viirs

        lat = np.array([[43.70, 43.70], [43.69, 43.69]])
        lon = np.array([[-79.40, -79.39], [-79.40, -79.39]])
        rad = np.array([[1.0, 10.0], [50.0, 100.0]])
        features, top = cells_from_viirs(
            rad,
            lat,
            lon,
            south=43.68,
            north=43.71,
            west=-79.41,
            east=-79.38,
            nasa_date="2025-06-15",
        )
        self.assertEqual(len(features), 4)
        by_id = {f["properties"]["id"]: f["properties"] for f in features}
        brightest = max(features, key=lambda f: f["properties"]["severity"])
        self.assertEqual(brightest["properties"]["rank"], 1)
        self.assertEqual(brightest["properties"]["tier"], 1)
        self.assertEqual(top[0]["rank"], 1)
        self.assertEqual(by_id[top[0]["id"]]["severity"], 100.0)


if __name__ == "__main__":
    unittest.main()
