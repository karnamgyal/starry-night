"""cells.geojson -> coverage.geojson: the exact outline of the analysed area.

  python 12_coverage.py toronto [--force]

The grid is masked to the city's real boundary, so the analysed area is an
irregular shape with a ragged lakeshore edge and interior gaps. A bounding box
would claim coverage over Mississauga, Vaughan and half of Lake Ontario, which
is precisely what we do NOT have data for.

So we trace the true boundary. Because the cells are a regular grid this is
exact and cheap: an edge of a filled cell is on the boundary exactly when the
cell across it is empty. Collect those edges, stitch them into closed rings,
done — no dissolve library, no simplification, no approximation.

OUTPUT (one FeatureCollection, two features)
  mask    a polygon covering the world with the coverage punched out as holes,
          so the site can dim everything it has no data for
  outline the coverage rings on their own, for a border stroke

Winding: edges are emitted clockwise around each filled cell, so outer rings and
hole rings come out with opposite winding for free — which is what makes the
mask render correctly without a point-in-polygon pass.
"""
from __future__ import annotations

import argparse
import json
import math
import sys

from common import DATA_DIR, M_PER_DEG_LAT, load_city, load_constants, write_json

# The mask's outer ring. Not a true world rectangle: latitudes beyond the Web
# Mercator limit are unprojectable and make the fill disappear entirely.
WORLD_RING = [
    (-180.0, -85.0),
    (180.0, -85.0),
    (180.0, 85.0),
    (-180.0, 85.0),
    (-180.0, -85.0),
]


def trace_rings(filled: set[tuple[int, int]]) -> list[list[tuple[int, int]]]:
    """Closed rings around a set of filled (row, col) grid cells.

    Corners are integer lattice points: corner (i, j) is the top-left of cell
    (row=j, col=i). Working in integers means endpoints match exactly, so
    stitching is a dictionary lookup rather than a floating-point tolerance.
    """
    # Directed edges, clockwise around each cell in (col, row) space where +col
    # is east and +row is south.
    edges: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for row, col in filled:
        sides = (
            ((col, row), (col + 1, row), (row - 1, col)),          # top
            ((col + 1, row), (col + 1, row + 1), (row, col + 1)),  # right
            ((col + 1, row + 1), (col, row + 1), (row + 1, col)),  # bottom
            ((col, row + 1), (col, row), (row, col - 1)),          # left
        )
        for start, end, neighbour in sides:
            if neighbour not in filled:
                edges.setdefault(start, []).append(end)

    rings: list[list[tuple[int, int]]] = []
    while edges:
        start = next(iter(edges))
        ring = [start]
        current = start
        while True:
            outgoing = edges.get(current)
            if not outgoing:
                # Open chain: only possible if the edge set is inconsistent.
                break
            nxt = outgoing.pop()
            if not outgoing:
                del edges[current]
            ring.append(nxt)
            current = nxt
            if current == start:
                break
        if len(ring) > 3:
            rings.append(ring)
    return rings


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    city = load_city(args.city)
    constants = load_constants()
    out_path = DATA_DIR / args.city / "coverage.geojson"
    cells_path = DATA_DIR / args.city / "cells.geojson"
    if out_path.exists() and not args.force:
        sys.exit(f"{out_path.name} exists (--force to redo)")
    if not cells_path.exists():
        sys.exit(f"{cells_path} missing - run 10_grid.py {args.city} first")

    with open(cells_path, encoding="utf-8") as f:
        cells = json.load(f)["features"]

    # Identical to 10_grid.py, so cells land on the same lattice they were laid
    # out on. Deriving it any other way risks a half-cell offset in the outline.
    cell_m = constants["grid"]["cell_size_m"]
    d_lat = cell_m / M_PER_DEG_LAT
    d_lng = cell_m / (M_PER_DEG_LAT * math.cos(math.radians(city.center[1])))
    west, south, east, north = tuple(city.bbox)

    filled = set()
    for feature in cells:
        lng, lat = feature["properties"]["center"]
        filled.add((int((north - lat) // d_lat), int((lng - west) // d_lng)))

    rings_grid = trace_rings(filled)
    if not rings_grid:
        sys.exit("no boundary rings traced - is cells.geojson empty?")

    def to_lnglat(corner: tuple[int, int]) -> list[float]:
        col, row = corner
        return [round(west + col * d_lng, 6), round(north - row * d_lat, 6)]

    rings = [[to_lnglat(c) for c in ring] for ring in rings_grid]
    rings.sort(key=len, reverse=True)

    lngs = [p[0] for r in rings for p in r]
    lats = [p[1] for r in rings for p in r]
    bbox = [min(lngs), min(lats), max(lngs), max(lats)]

    payload = {
        "type": "FeatureCollection",
        "coverage": {
            "n_cells": len(filled),
            "n_rings": len(rings),
            "cell_size_m": cell_m,
            "bbox": [round(v, 6) for v in bbox],
            "note": ("Exact outline of the analysed grid, traced from cell "
                     "adjacency. Everything outside it has no measurement."),
        },
        "features": [
            {
                "type": "Feature",
                "properties": {"role": "mask"},
                "geometry": {
                    "type": "Polygon",
                    # World first, coverage rings after: interior rings are
                    # holes, so this fills everywhere we have NO data.
                    "coordinates": [[list(p) for p in WORLD_RING]] + rings,
                },
            },
            {
                "type": "Feature",
                "properties": {"role": "outline"},
                "geometry": {"type": "MultiLineString", "coordinates": rings},
            },
        ],
    }
    write_json(out_path, payload)
    print(f"traced {len(rings)} ring(s) around {len(filled):,} cells")
    print(f"largest ring: {len(rings[0]):,} points; bbox {payload['coverage']['bbox']}")


if __name__ == "__main__":
    main()
