"""Tiny HTTP API so the Expo / Next app can call the Duriscoe pipeline.

Run from the repo root:

    pip install -r viirs_duriscoe/requirements.txt
    python -m viirs_duriscoe.server

Default radiance input is EOG annual VNL (Toronto cells). Optional
``source=vnp46a2`` keeps the old NASA daily path.
"""

from __future__ import annotations

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from .eog_vnl import DEFAULT_RADIUS_KM
from .pipeline import nearest_named_location, skyglow_at, skyglow_payload

app = FastAPI(title="starry-night skyglow", version="0.2")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/skyglow")
def skyglow(
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
    radius_km: float = Query(DEFAULT_RADIUS_KM, gt=0, le=400),
    source: str = Query("eog_vnl", pattern="^(eog_vnl|vnp46a2)$"),
    year: int = Query(2024, ge=2013, le=2030),
) -> dict:
    try:
        result, grid = skyglow_at(
            lat, lon, date=None, radius_km=radius_km, source=source, eog_year=year
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    place = nearest_named_location(lat, lon)
    return skyglow_payload(result, grid, lat=lat, lon=lon, place=place)


def main() -> None:
    import uvicorn

    uvicorn.run(
        "viirs_duriscoe.server:app",
        host="0.0.0.0",
        port=8000,
        reload=False,
    )


if __name__ == "__main__":
    main()
