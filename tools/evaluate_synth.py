"""Score whole hands on unseen synthetic diagrams, by layout."""

import json
import sys
from collections import Counter

import cv2
import torch

from reader import audit, characters, interpret, load, pieces_on
from synth import sample

LABELS = "▲△先後上下攻受玉"


def main():
    model, part, count = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    torch.set_num_threads(2)
    cv2.setNumThreads(1)
    net = load(model)
    tally = Counter()
    for seed in range(900_000_000 + part * count, 900_000_000 + (part + 1) * count):
        image, _, truth = sample(seed, describe=True)
        chars = characters(net, image)
        sides, flip = interpret(chars, image)
        audit(sides, pieces_on(chars))
        # Without owner labels the orientation is unknowable, so compare by place.
        key = truth["layout"]
        order = "bw" if flip == truth["flip"] or any(side.text[:1] in LABELS for side in sides.values() if side.text) else "wb"
        tally[key, "n"] += 2
        for side, want in zip(order, truth["truth"]):
            s = sides[side]
            if s.status == "hold" or (s.status == "absent" and want is not None):
                verdict = "hold"
            elif want is None:
                verdict = "right" if s.status == "absent" else "WRONG"
            elif "rest" in want:
                verdict = "right" if s.status == "rest" else "WRONG"
            else:
                verdict = "right" if s.status == "read" and s.hand == want else "WRONG"
            tally[key, verdict] += 1
            if verdict == "WRONG" or (verdict == "hold" and truth["cell"] >= 22):
                print(verdict, seed, key, side, truth["cell"], want, "<-", s.status, s.text, s.reason, file=sys.stderr)
    print(json.dumps({" ".join(k): v for k, v in tally.items()}))


if __name__ == "__main__":
    main()
