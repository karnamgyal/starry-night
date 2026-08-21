"""cell + fixtures + savings -> zones/<id>/diagnosis.json (Claude structured output: headline, cause, fix, caveat; temperature 0)

Idempotent: skip any output that already exists. Outputs must validate
against schemas.py before being written. See docs/SPEC.md sections 7-10.
"""


def main() -> None:
    raise NotImplementedError("60_diagnose: not implemented yet")


if __name__ == "__main__":
    main()
