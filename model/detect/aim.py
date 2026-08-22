"""Pole-aimed Street View Static fetches.

  from aim import fetch_aimed
  fetch_aimed(pole_lat, pole_lng) -> Path | None   (cached JPEG, or no imagery)

Instead of pointing the camera down the road (the sv_*.jpg default), find the
nearest panorama to the pole via the free metadata endpoint, compute the
initial great-circle bearing from the panorama to the pole, and request a
frame aimed at it (pitch up so the luminaire is in frame). Every image is
cached by (lat, lng, heading) under pipeline/raw/svcache/ so reruns and
dataset builds never re-bill.
"""
from __future__ import annotations

import math
import os
import shutil
from pathlib import Path

import requests
from dotenv import load_dotenv

PIPELINE_DIR = Path(__file__).resolve().parents[2] / "pipeline"
CACHE_DIR = PIPELINE_DIR / "raw" / "svcache"

META_URL = "https://maps.googleapis.com/maps/api/streetview/metadata"
IMAGE_URL = "https://maps.googleapis.com/maps/api/streetview"
IMG_SIZE = "640x640"
PITCH_DEG = 20   # tilt up: the luminaire sits ~8 m above the camera
FOV_DEG = 80
RADIUS_M = 50    # only accept panoramas close enough to see the pole
SOURCE = "outdoor"


def _key() -> str:
    load_dotenv(PIPELINE_DIR / ".env")
    key = os.environ.get("GOOGLE_MAPS_API_KEY")
    if not key:
        raise SystemExit("GOOGLE_MAPS_API_KEY missing from pipeline/.env")
    return key


def initial_bearing(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Initial great-circle bearing from point 1 to point 2, degrees 0..360."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    d_lng = math.radians(lng2 - lng1)
    x = math.sin(d_lng) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(d_lng)
    return (math.degrees(math.atan2(x, y)) + 360.0) % 360.0


def aim_params(pano_lat: float, pano_lng: float,
               pole_lat: float, pole_lng: float) -> dict:
    """Street View Static params aiming the camera from the panorama at the pole."""
    return {
        "size": IMG_SIZE,
        "location": f"{pano_lat},{pano_lng}",
        "heading": round(initial_bearing(pano_lat, pano_lng, pole_lat, pole_lng), 1),
        "pitch": PITCH_DEG,
        "fov": FOV_DEG,
        "radius": RADIUS_M,
        "source": SOURCE,
    }


def fetch_aimed(pole_lat: float, pole_lng: float,
                dest: Path | None = None) -> Path | None:
    """Cached pole-aimed image. None when no panorama exists within RADIUS_M."""
    key = _key()
    meta = requests.get(META_URL, params={
        "location": f"{pole_lat},{pole_lng}", "radius": RADIUS_M,
        "source": SOURCE, "key": key,
    }, timeout=30).json()
    if meta.get("status") != "OK":
        return None
    pano_lat = meta["location"]["lat"]
    pano_lng = meta["location"]["lng"]
    params = aim_params(pano_lat, pano_lng, pole_lat, pole_lng)

    cached = CACHE_DIR / (
        f"aim_{pano_lat:.6f}_{pano_lng:.6f}_h{params['heading']:.1f}.jpg")
    if not cached.exists():
        resp = requests.get(IMAGE_URL, params={**params, "key": key}, timeout=60)
        resp.raise_for_status()
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cached.write_bytes(resp.content)
    if dest is not None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(cached, dest)
        return dest
    return cached
