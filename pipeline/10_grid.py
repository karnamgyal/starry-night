"""atlas GeoTIFF + city bbox -> web/public/data/<city>/cells.geojson (id, severity, tier, rank, bortle, stars_visible, center) and top.json

Idempotent: skip any output that already exists. Outputs must validate
against schemas.py before being written. See docs/SPEC.md sections 7-10.
"""


def main() -> None:
    raise NotImplementedError("10_grid: not implemented yet")


if __name__ == "__main__":
    main()
