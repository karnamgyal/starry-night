"""VIIRS 2012-24 stack -> adds growth_pct_yr, years{2012..2024}, proj{2025..2030} to cells.geojson (per-cell OLS slope on log radiance)

Idempotent: skip any output that already exists. Outputs must validate
against schemas.py before being written. See docs/SPEC.md sections 7-10.
"""


def main() -> None:
    raise NotImplementedError("20_trend: not implemented yet")


if __name__ == "__main__":
    main()
