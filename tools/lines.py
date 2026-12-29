"""Find boxes ruled like a board."""

import cv2
import numpy as np


def ruled(patch, axis):
    """Lines out of eight that cross a box where a board would have them."""
    profile = patch.mean(axis) / 255
    cell = len(profile) / 9
    return sum(profile[int((i - 0.22) * cell) : int((i + 0.22) * cell)].max() > 0.38 for i in range(1, 9))


def trimmed(patch):
    """Part of a box that is ruled like a board, or None.

    Print that touches the frame widens the box beyond the board.
    """
    spans = []
    for axis in (0, 1):
        n = patch.shape[1 - axis]
        cuts = sorted(((a, b) for a in range(5) for b in range(5)), key=sum)
        for a, b in cuts:
            lo, hi = n * a * 3 // 100, n - n * b * 3 // 100
            if ruled(patch[:, lo:hi] if axis == 0 else patch[lo:hi], axis) == 8:
                spans.append((lo, hi))
                break
        else:
            return None
    return spans


def grids(image, dilation=5, depth=12, trim=False):
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    ink = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, depth
    )
    # Join near-parallel lines across broken intersections.
    joined = np.zeros_like(ink)
    for shape in [(20, 1), (1, 20)]:
        lines = cv2.morphologyEx(
            ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, shape)
        )
        joined |= lines
    joined = cv2.dilate(joined, np.ones((dilation, dilation), np.uint8))
    for c in cv2.findContours(joined, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]:
        x, y, w, h = cv2.boundingRect(c)
        if min(w, h) < 135 or not 0.62 < w / h < 1.3:
            continue
        patch = joined[y : y + h, x : x + w]
        if trim:
            if spans := trimmed(patch):
                (a, b), (c, d) = spans
                yield x + a, y + c, b - a, d - c
        elif min(ruled(patch, 0), ruled(patch, 1)) >= 6:
            yield x, y, w, h
