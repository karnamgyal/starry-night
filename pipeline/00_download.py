"""fetch rasters + night texture into raw/ (atlas GeoTIFF, VIIRS 2012-2024 tile, NASA Black Marble)

Idempotent: skip any output that already exists. Outputs must validate
against schemas.py before being written. See docs/SPEC.md sections 7-10.
"""


def main() -> None:
    raise NotImplementedError("00_download: not implemented yet")


if __name__ == "__main__":
    main()
