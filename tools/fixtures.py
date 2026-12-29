"""Record what the Python reader does with every input of test_reader.py.

The tests in extension/ check the TypeScript port against the result.
"""

import copy
import json
import unittest
from pathlib import Path

import numpy as np

import reader

NAMES = "x y size name p rot".split()


def plain(value):
    if isinstance(value, (np.floating, np.integer, np.bool_)):
        return value.item()
    raise TypeError(type(value))


def rows(chars):
    return [[getattr(c, k) for k in NAMES] for c in chars]


def outcome(sides, flip):
    return dict(flip=bool(flip), **{k: dict(status=s.status, hand=s.hand, reason=s.reason) for k, s in sides.items()})


def cases():
    import test_reader

    found = []
    interpret, audit = reader.interpret, reader.audit

    def recorded(chars, *rest):
        given = rows(chars)
        sides, flip = interpret(chars, *rest)
        checked = copy.deepcopy(sides)
        audit(checked, reader.pieces_on(chars))
        found.append(dict(chars=given, before=outcome(sides, flip), after=outcome(checked, flip)))
        return sides, flip

    test_reader.interpret = recorded
    result = unittest.TextTestRunner(verbosity=0).run(unittest.defaultTestLoader.loadTestsFromModule(test_reader))
    assert result.wasSuccessful()
    out = Path("extension/test/fixtures/cases.json")
    # One case a line keeps later changes readable.
    text = ",\n".join(json.dumps(f, ensure_ascii=False, default=plain) for f in found)
    out.write_text(f"[\n{text}\n]\n")
    print(len(found), "cases")


if __name__ == "__main__":
    cases()
