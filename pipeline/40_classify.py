"""sv_*.jpg -> zones/<id>/fixtures.json via model/predict.py (drop confidence < threshold from constants.yaml)

Idempotent: skip any output that already exists. Outputs must validate
against schemas.py before being written. See docs/SPEC.md sections 7-10.
"""


def main() -> None:
    raise NotImplementedError("40_classify: not implemented yet")


if __name__ == "__main__":
    main()
