"""Read hands from a diagram: board detection, characters, then grammar."""

import re
from dataclasses import dataclass, field, replace
from itertools import combinations, product

import cv2
import numpy as np

from lines import grids
from synth import BASE, CELL, CLASSES, COORDS, DIGITS, MARGIN, MAX, PIECES, SIZE

HAND = "".join(MAX)
KANJI = DIGITS[:10]
SURE = 0.9
UNOWNED = "駒台の持ち主が不明"
STAIN = "未読の文字"
UNTURNED = "向きが不明"
OWNERS = dict(先手="b", 下手="b", 攻方="b", 後手="w", 上手="w", 受方="w", 玉方="w")
NUMBER = "(?:十[一二三四五六七八九]?|[一二三四五六七八九]|[1-9][0-9]?)"
ITEM = f"([{HAND}])(?:×?({NUMBER})[枚つ]?)?、?"
# No number stands before a piece, so one there is a misread equals sign.
EQUALS = f"(?::|[二一1](?=[{HAND}な]))?"
LINE = re.compile(
    "(?P<mark>[▲△])?(?:(?P<owner>先手|後手|上手|下手|攻方|受方|玉方)方?|(?P<name>[^持]{1,8}?)(?=の?持))?の?"
    f"(?P<word>持ち?駒|持)?{EQUALS}(?:(?P<none>なし|無し?|(?<=[手方駒持▲△])な|(?<=[駒持])\\??し)|(?P<rest>残り[駒全部すべて?]{{0,5}}|残駒|残[り駒全部すべて?]{{2,6}})|(?P<items>(?:{ITEM})+))"
)


# Player names stand between a mark and the pieces, set apart by a gap.
LABEL = re.compile("(?P<mark>[▲△])?(?:(?P<owner>先手|後手|上手|下手|攻方|受方|玉方)方?)?の?(?P<word>持ち?駒|持(?![ち駒]))?:?")
ITEMS = re.compile(f"(?:{ITEM})+|なし")
# A lone 持 or 駒 is usually a misread caption, not the start of a hand.
SIGN = re.compile(f"持ち?駒|駒ち?持|[持駒]{{1,2}}[?]?(?:[{HAND}]|な|無|残)")


@dataclass
class Char:
    x: float
    y: float
    size: float
    name: str
    p: float
    rot: bool
    p_rot: float


@dataclass
class Side:
    status: str = "absent"  # read, rest, hold or absent
    hand: dict = field(default_factory=dict)
    text: str = ""
    reason: str = ""
    others: list = field(default_factory=list)  # further readings of the same hand
    sure: bool = True  # whether every piece kind was read with confidence
    piled: set = field(default_factory=set)  # kinds whose images overlap
    adrift: bool = False  # which player it belongs to rests on a guess
    inferred: bool = False  # settled by the totals rather than by reading


def lattice(profile, start, length):
    """Offset and pitch of ten equally spaced lines near an estimate."""
    # A frame may enclose the board and a caption, so allow a smaller board.
    reach = length / 9 * 0.35
    at = np.arange(start - reach, start + length * 0.3, 0.5)[:, None, None]
    pitch = np.linspace(length / 9 * 0.72, length / 9 * 1.02, 100)[None, :, None]
    pos = np.round(at + np.arange(10) * pitch).astype(int)
    inside = (pos[..., 0] >= 0) & (pos[..., -1] < len(profile))
    values = profile[np.clip(pos, 0, len(profile) - 1)]
    score = np.where(inside, values.sum(-1) + 2 * values.min(-1), -1)
    i, j = np.unravel_index(score.argmax(), score.shape)
    return score[i, j], at[i, 0, 0], pitch[0, j, 0]


def align(ink, corners):
    """Shift a board by whole cells to where its crossing lines run.

    A stand as deep as one cell adds an edge that looks like another rank,
    but the files do not continue through it.
    """
    cell, pad = 24, 2
    a, b = pad * cell, (pad + 9) * cell
    dest = np.array([[a, a], [b, a], [b, b], [a, b]], np.float32)
    n = (2 * pad + 9) * cell
    for axis in (0, 1):
        flat = cv2.warpPerspective(ink, cv2.getPerspectiveTransform(corners, dest), (n, n)) / 255
        flat = flat if axis == 0 else flat.T
        columns = [flat[:, a + i * cell - 2 : a + i * cell + 3].max(1) for i in range(1, 9)]
        rows = np.array([[c[j * cell + 4 : (j + 1) * cell - 3].mean() for c in columns] for j in range(9 + 2 * pad)])
        depth = np.median(rows, 1)
        totals = [depth[i : i + 9].sum() for i in range(2 * pad + 1)]
        best = int(np.argmax(totals))
        if best != pad and totals[best] > totals[pad] + 0.38:
            step = (corners[3] - corners[0] if axis == 0 else corners[1] - corners[0]) / 9
            corners = (corners + (best - pad) * step).astype(np.float32)
    return corners


def find_boards(image):
    """Corner sets of candidate boards, with a line score for each."""
    scale = 1200 / max(image.shape[:2])
    big = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA)
    gray = cv2.cvtColor(big, cv2.COLOR_RGB2GRAY)
    found = []
    # The pale grid of a spreadsheet joins the board to its surroundings.
    for depth, floor, trim in ((12, 8, False), (48, 48, False), (12, 8, True), (48, 48, True)):
        boxes = next((b for d in (5, 3, 9) if (b := list(grids(big, d, depth, trim)))), [])
        if boxes:
            break
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, floor)
    dark = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 48)
    for x, y, w, h in boxes:
        corners = []
        scores = []
        fits = {}
        for axis, (s, n, t, m) in enumerate([(x, w, y, h), (y, h, x, w)]):
            def fit(lo, hi):
                band = ink[lo:hi, :] if axis == 0 else ink[:, lo:hi].T
                k = np.ones((max(3, m // 24), 1), np.uint8)
                line = cv2.morphologyEx(np.ascontiguousarray(band), cv2.MORPH_OPEN, k)
                profile = cv2.dilate(line, np.ones((1, 3), np.uint8)).mean(0) / 255
                score, at, pitch = lattice(profile, s, n)
                return score / 12, (at, at + 9 * pitch, (lo + hi) / 2)

            t, m = max(t, 0), min(m, ink.shape[axis] - max(t, 0))
            whole = fit(t, t + m)
            halves = [fit(t, t + m // 2), fit(t + m // 2, t + m)]
            tilted = sum(q for q, _ in halves) / 2 > whole[0] * 1.15
            scores.append(min(q for q, _ in halves) if tilted else whole[0])
            for part, (_, (a, b, middle)) in enumerate(halves):
                # Follow a small tilt only where it explains the lines better.
                fits[axis, part] = (a, b, middle) if tilted else (*whole[1][:2], middle)

        def edge(axis, end):
            (a, b) = fits[axis, 0], fits[axis, 1]
            slope = (b[end] - a[end]) / (b[2] - a[2])
            return a[end] - slope * a[2], slope

        for ex, ey in ((0, 0), (1, 0), (1, 1), (0, 1)):
            cx, sx = edge(0, ex)
            cy, sy = edge(1, ey)
            px = (cx + sx * cy) / (1 - sx * sy)
            corners.append([px, cy + sy * px])
        # Pale lines may go on beyond the board, dark ones do not.
        found.append((min(scores), align(dark, align(ink, np.array(corners, np.float32))) / scale))
    found.sort(key=lambda f: -f[0])
    largest = max((np.linalg.norm(c[1] - c[0]) for _, c in found), default=0)
    if largest < max(image.shape[:2]) / 2 and (part := cut_board(image)):
        # Without its missing squares only a single cell would look like a board.
        if largest / 9 < 0.6 * part.pitch[0]:
            return [(1.0, part.corners)]
    return found


@dataclass
class Part:
    """A board of which only some files or ranks are printed."""

    corners: np.ndarray  # of the whole board, partly outside the diagram
    pitch: tuple
    box: tuple  # left, top, right and bottom of the printed lines
    missing: tuple  # files or ranks cut off at the left, top, right and bottom


def cut_board(image):
    """Find a board whose lines run on past its last square, as a crop leaves them."""
    scale = 1200 / max(image.shape[:2])
    big = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA)
    gray = cv2.cvtColor(big, cv2.COLOR_RGB2GRAY)
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 12)
    # Lines cross several squares, strokes of characters do not.
    reach = 240
    across = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((1, reach), np.uint8))
    down = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((reach, 1), np.uint8))
    count, _, stats, _ = cv2.connectedComponentsWithStats(cv2.dilate(across | down, np.ones((5, 5), np.uint8)))
    if count < 2:
        return None
    x, y, w, h = stats[1 + stats[1:, 2:4].prod(1).argmax()][:4]
    spans = []
    for lines, start, size in ((down[y : y + h, x : x + w].mean(0) / 255, x, w), (across[y : y + h, x : x + w].mean(1) / 255, y, h)):
        at = np.flatnonzero(cv2.dilate(lines[None], np.ones((1, 5), np.uint8))[0] > 0.6)
        if not len(at):
            return None
        at = [g.mean() for g in np.split(at, np.flatnonzero(np.diff(at) > 1) + 1)]
        steps = np.diff(at)
        if not 4 <= len(steps) <= 9 or steps.max() > 1.12 * steps.min():
            return None
        pitch = (at[-1] - at[0]) / len(steps)
        ends = at[0] / pitch, (size - 1 - at[-1]) / pitch
        lost = 9 - len(steps)
        # Lines end at the frame of the board and stick out where it is cut.
        if lost and (max(ends) < 0.08 or max(ends) < 2 * min(ends) or max(ends) > 1):
            return None
        first = ends[0] > ends[1]
        spans.append((start + at[0], start + at[-1], pitch, lost if first else 0, 0 if first else lost, start, start + size))
    (x0, x1, px, left, right, bx0, bx1), (y0, y1, py, top, bottom, by0, by1) = spans
    if not (left or right or top or bottom) or not 0.8 < px / py < 1.25:
        return None
    a, b, c, d = x0 - left * px, y0 - top * py, x1 + right * px, y1 + bottom * py
    corners = np.array([[a, b], [c, b], [c, d], [a, d]], np.float32) / scale
    box = (bx0 if left else x0, by0 if top else y0, bx1 if right else x1, by1 if bottom else y1)
    return Part(corners, (px / scale, py / scale), tuple(v / scale for v in box), (left, top, right, bottom))


def completed(image, corners):
    """Draw the missing squares, moving what stands beside a cut out of the way."""
    if np.linalg.norm(corners[1] - corners[0]) < max(image.shape[:2]) / 2 or not (part := cut_board(image)):
        return image, corners
    px, py = part.pitch
    if np.abs(part.corners - corners).max() > 0.3 * px:
        return image, corners
    left, top, right, bottom = (int(np.ceil(n * p)) for n, p in zip(part.missing, (px, py, px, py)))
    height, width = image.shape[:2]
    x0, y0, x1, y1 = (int(round(v)) for v in part.box)
    paper = np.median(image.reshape(-1, 3), 0).astype(np.uint8)
    out = np.full((height + top + bottom, width + left + right, 3), paper, np.uint8)
    at = lambda y, x: np.s_[y : y + height, x : x + width]
    out[at(top, left)] = image
    # Hands beside a cut edge keep their distance to the completed board.
    if left:
        out[top : top + height, : left + x0] = paper
        out[top : top + height, :x0] = image[:, :x0]
    if right:
        out[top : top + height, left + x1 :] = paper
        out[top : top + height, left + x1 + right :] = image[:, x1:]
    inside = np.s_[left + x0 : left + x1]
    if top:
        out[: top + y0, inside] = paper
        out[:y0, inside] = image[:y0, x0:x1]
    if bottom:
        out[top + y1 :, inside] = paper
        out[top + y1 + bottom :, inside] = image[y1:, x0:x1]
    whole = part.corners + np.array([left, top], np.float32)
    (a, b), (c, d) = whole[0], whole[2]
    for i in range(10):
        x, y = (int(round(s + (e - s) * i / 9)) for s, e in ((a, c), (b, d)))
        hidden = (left and i < part.missing[0]) or (right and i > 9 - part.missing[2])
        rows = [(b, d)] if hidden else [(b, top + y0)] * bool(top) + [(top + y1, d)] * bool(bottom)
        for lo, hi in rows:
            out[int(round(lo)) : int(round(hi)) + 1, x] = 0
        hidden = (top and i < part.missing[1]) or (bottom and i > 9 - part.missing[3])
        columns = [(a, c)] if hidden else [(a, left + x0)] * bool(left) + [(left + x1, c)] * bool(right)
        for lo, hi in columns:
            out[y, int(round(lo)) : int(round(hi)) + 1] = 0
    return out, whole.astype(np.float32)


def normalise(image, corners, cell=CELL, window=(-MARGIN, -MARGIN, SIZE / CELL, SIZE / CELL)):
    """Warp a window, given in board cells, to a fixed cell size."""
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    side = np.linalg.norm(corners[1] - corners[0]) / 9
    shrink = 1.0
    if side > cell * 1.2:
        shrink = cell * 1.1 / side
        gray = cv2.resize(gray, None, fx=shrink, fy=shrink, interpolation=cv2.INTER_AREA)
    left, top, width, height = window
    x, y, n = -left * cell, -top * cell, 9 * cell
    dest = np.array([[x, y], [x + n, y], [x + n, y + n], [x, y + n]], np.float32)
    m = cv2.getPerspectiveTransform(corners * shrink, dest)
    paper = float(np.median(gray))
    size = round(width * cell), round(height * cell)
    return cv2.warpPerspective(gray, m, size, flags=cv2.INTER_CUBIC, borderValue=paper)


ZOOM = 64
FINE = 96  # for print about a quarter of a cell high
# Left, right, above and below the board, overlapping it by half a cell.
STRIPS = [(-3.5, -3.5, 4, 16), (8.5, -3.5, 4, 16), (-0.5, -3.5, 10, 4), (-0.5, 8.5, 10, 4)]


def enlarged(net, image, corners, zoom=ZOOM):
    """Characters around the board, read at a larger scale."""
    found = []
    strip = {}
    for window in STRIPS:
        ratio = zoom / CELL
        for c in characters(net, normalise(image, corners, zoom, window), packed=True):
            c.x = (c.x + MARGIN) / ratio + window[0]
            c.y = (c.y + MARGIN) / ratio + window[1]
            c.size /= ratio
            if not (0 < c.x < 9 and 0 < c.y < 9):
                found.append(c)
                strip[id(c)] = window
    # The strips overlap at the corners, where an edge may shift a reading.
    unique = []
    for c in sorted(found, key=lambda c: -c.p):
        if not any(np.hypot(c.x - u.x, c.y - u.y) < (0.1 * u.size + 0.02 if strip[id(c)] == strip[id(u)] else 0.3 * u.size + 0.04) for u in unique):
            unique.append(c)
    text = [c.size for c in unique if c.name in HAND + "持駒"]
    if zoom < FINE and len(text) > 1 and np.median(text) < 0.36 and np.linalg.norm(corners[1] - corners[0]) / 9 > ZOOM:
        return enlarged(net, image, corners, FINE)
    return unique


def not_a_count(digit, chars):
    """Whether a digit belongs to a clock, a sentence or a long number."""
    run, rest = [digit], [c for c in chars if c is not digit and (c.name in DIGITS or c.name == "other" and c.p > 0.5 or c.name == ":")]
    for d in run:
        near = [c for c in rest if abs(c.y - d.y) < 0.35 * d.size and abs(c.x - d.x) < 1.2 * d.size and 0.6 < c.size / d.size < 1.7]
        run += near
        rest = [c for c in rest if all(c is not n for n in near)]
    solid = [c for c in run if c.p > 0.3]
    return any(c.name in ("other", ":") for c in run) or len(solid) > 2


def combine(chars, small):
    """Take counts beside loose pieces from the enlarged reading.

    Everything else needs the surroundings that the strips cut off.
    """
    outside = lambda c: not (-0.1 < c.x < 9.1 and -0.1 < c.y < 9.1)
    apart = lambda a, b: np.hypot(a.x - b.x, a.y - b.y)
    pieces = [c for c in chars if outside(c) and c.name in HAND and c.size > 0.36 and c.p > 0.5]
    numbers = coordinates(chars)
    taken = []
    for d in sorted(small, key=lambda d: -d.p):
        if d.name not in DIGITS or d.p < 0.5 or not outside(d):
            continue
        if not_a_count(d, small):
            continue
        if any(apart(d, c) < 0.3 * d.size + 0.03 and c.p >= SURE and c.name in DIGITS for c in chars):
            continue
        if any(apart(d, n) < 0.3 for n in numbers) or not any(0.2 * c.size < apart(d, c) < 1.6 * c.size for c in pieces):
            continue
        if all(apart(d, t) > 0.36 * min(d.size, t.size) for t in taken):
            taken.append(d)
    rest = []
    for c in chars:
        over = [d for d in taken if apart(c, d) < 0.45 * max(c.size, d.size)]
        if outside(c) and (c.size < 0.6 or c.name in DIGITS) and c.name not in HAND and over and not any(c is n for n in numbers):
            if c.name in DIGITS and c.p > max(d.p for d in over):
                taken = [d for d in taken if all(d is not o for o in over)]
            else:
                continue
        rest.append(c)
    return rest + taken


def characters(net, canvas, low=0.12, packed=False):
    """Decode detector output into characters in board cell units."""
    out = net(canvas[None, None].astype(np.float32))[0]
    logits = out[:-2]
    p = np.exp(logits - logits.max(0))
    p /= p.sum(0)
    smooth = cv2.blur(p.transpose(1, 2, 0), (3, 3)).transpose(2, 0, 1)
    # The raw map separates small neighbours; the smooth one breaks ties.
    score = 1 - (p[0] + smooth[0]) / 2
    peak = (score == cv2.dilate(score, np.ones((3, 3)))) & (score > low)
    found = []
    for y, x in zip(*np.nonzero(peak)):
        if not (0 < y < score.shape[0] - 1 and 0 < x < score.shape[1] - 1):
            continue
        near = np.s_[y - 1 : y + 2, x - 1 : x + 2]
        weight = 1 - p[0][near]
        gy, gx = np.mgrid[near]
        cx, cy = (gx * weight).sum() / weight.sum(), (gy * weight).sum() / weight.sum()
        k = int(smooth[1:, y, x].argmax()) + 1
        # Edge pixels dilute the average, so compare classes in the core.
        core = p[:, y, x]
        turn = 1 / (1 + np.exp(-out[-2, y, x]))
        size = 16 * np.exp(np.clip(out[-1, y, x], -1.5, 1.5)) / CELL
        unit = 4 / CELL
        found.append(
            Char((cx + 0.5) * unit - MARGIN, (cy + 0.5) * unit - MARGIN, size, CLASSES[k],
                 float(max(core[k], smooth[k, y, x])), bool(turn > 0.5), float(max(turn, 1 - turn)))
        )  # fmt: skip
    kept = []
    for c in sorted(found, key=lambda c: -c.p):
        # Interfaces fan out equal pieces so that they overlap.
        def apart(k):
            size, level = min(c.size, k.size), abs(c.y - k.y) < 0.12 * c.size
            if packed and c.name == k.name and c.name in HAND and level:
                return abs(c.x - k.x) > 0.2 * size + 0.06
            if {c.name, k.name} <= set("0123456789") and level:
                # Digits of one number stand half a size apart.
                return abs(c.x - k.x) > 0.36 * size
            return abs(c.x - k.x) + abs(c.y - k.y) > 0.42 * size + 0.06

        if all(map(apart, kept)):
            kept.append(c)
    return kept


def number(text):
    if not text:
        return 1
    if text.isascii():
        return int(text)
    if text[0] == "十":
        return 10 + (KANJI.index(text[1]) + 1 if len(text) > 1 else 0)
    return KANJI.index(text) + 1


def coordinates(chars):
    """Rank and file numbers: a straight row of them along one edge."""
    # Each stands at the middle of its rank or file, unlike a count nearby.
    centred = lambda v: 0 < v < 9 and abs(v % 1 - 0.5) < 0.3
    marked = [c for c in chars if c.name in ("coord", *COORDS)]
    digits = [c for c in chars if c.name in DIGITS]
    found = {}
    for c in marked:
        beside = 0 < c.y < 9
        if max(-c.x, c.x - 9, -c.y, c.y - 9) >= 1.3:
            continue
        if beside:
            level = lambda o: abs(c.x - o.x) < 0.2 and centred(o.y)
        else:
            level = lambda o: abs(c.y - o.y) < 0.2 and centred(o.x)
        if sum(map(level, marked)) >= 5:
            # A number read as a plain digit still belongs to the row.
            found |= {id(o): o for o in [*filter(level, marked), *filter(level, digits)]}
    return list(found.values())


def turned_board(numbers):
    """Whether rank and file numbers show the view from gote, or None."""
    votes = 0
    for beside in (True, False):
        row = [c for c in numbers if c.name in COORDS and (0 < c.y < 9 and not 0 < c.x < 9) == beside]
        for c in row:
            along = c.y if beside else c.x
            # Files run right to left and ranks downwards for sente.
            usual = along + 0.5 if beside else 9.5 - along
            n = int(c.name[1])
            if abs(usual - (10 - usual)) > 1:
                votes += int(abs(n - usual) < 0.4) - int(abs(n - (10 - usual)) < 0.4)
    return votes < 0 if abs(votes) >= 4 else None


def lines(chars):
    """Text runs around the board, each ordered in reading direction."""
    numbers = set(map(id, coordinates(chars)))
    outside = [c for c in chars if not (-0.1 < c.x < 9.1 and -0.1 < c.y < 9.1) and id(c) not in numbers]
    # A faint mark is no evidence of who owns the pieces next to it.
    outside = [c for c in outside if c.name not in "▲△" or c.p >= SURE]
    for c in outside:
        # Only な or 無 stands before し, so an unread glyph there is known.
        if c.name == "other" and (
            tail := [s for s in outside if s.name == "し" and s.p >= SURE and s.rot == c.rot and abs(s.y - c.y) < 0.3 * s.size and 0.3 * s.size < (c.x - s.x if s.rot else s.x - c.x) < 1.2 * s.size]
        ):
            c.name, c.p = "な", tail[0].p
    runs = []
    is_beside = lambda c: -0.6 < c.y < 9.5 and not -0.1 < c.x < 9.1
    beside = [c for c in outside if is_beside(c)]
    level = [c for c in outside if not is_beside(c)]
    # A row above or below the board may run past its side.
    while True:
        more = [
            c for c in beside
            if any(abs(c.y - o.y) < 0.25 * o.size and 0.4 * o.size < abs(c.x - o.x) < 2.2 * o.size and 0.6 < c.size / o.size < 1.6 for o in level)
            and not any(abs(c.x - b.x) < 0.3 * c.size and 0.5 * c.size < abs(c.y - b.y) < 1.8 * c.size for b in beside)
        ]  # fmt: skip
        if not more:
            break
        level += more
        beside = [c for c in beside if all(c is not m for m in more)]
    # Columns may run past the corner of the board.
    while True:
        more = [
            c for c in level
            if any(abs(c.x - b.x) < 0.25 * b.size and 0.5 * b.size < abs(c.y - b.y) < 1.3 * b.size and 0.45 < c.size / b.size < 1.6 for b in beside)
            and not any(o is not c and abs(o.y - c.y) < 0.3 * c.size and abs(o.x - c.x) < 1.3 * c.size for o in level)
        ]  # fmt: skip
        if not more:
            break
        beside += more
        level = [c for c in level if all(c is not m for m in more)]
    for group, vertical in ((beside, True), (level, False)):
        along = (lambda c: c.y) if vertical else (lambda c: c.x)
        across = (lambda c: c.x) if vertical else (lambda c: c.y)
        rows = []
        if vertical:
            used = set()
            for c in group:
                if c.name in HAND:
                    count = sorted(
                        (d for d in group if d.name in DIGITS and 0.3 < abs(d.x - c.x) < 2 and abs(d.y - c.y) < 0.4 and d.size < c.size * 1.3),
                        key=lambda d: d.x,
                    )
                    if count and not any(
                        o is not c and o.name in HAND and abs(o.y - d.y) < 0.4 and abs(o.x - d.x) < abs(c.x - d.x)
                        for d in count for o in group
                    ):  # fmt: skip
                        c.count = count[::-1] if count[0].rot and c.rot else count
                        used |= set(map(id, count))
            group = [c for c in group if id(c) not in used]
        for c in sorted(group, key=lambda c: (c.p < SURE, along(c))):
            for row in rows:
                ref = min(row, key=lambda r: abs(along(r) - along(c)))
                size = max(ref.size, c.size)
                # Small print next to piece images is not part of their column.
                if vertical and min(ref.size, c.size) < 0.6 * size and not {ref.name, c.name} & set(DIGITS + "、つ×枚"):
                    continue
                if abs(across(ref) - across(c)) < 0.42 * size and abs(along(ref) - along(c)) < 9:
                    row.append(c)
                    break
            else:
                rows.append([c])
        for row in rows:
            row.sort(key=along)
            # Break where the gap is too wide for one phrase.
            part = [row[0]]
            for a, b in zip(row, row[1:]):
                starts = b.name in "▲△" and not b.rot or a.name in "▲△" and a.rot
                reach = max(a.size, b.size)
                # A lone mark far from the pieces is an icon or a move list.
                starts |= {a.name, b.name} & {"▲", "△"} != set() and along(b) - along(a) > 2.6 * reach
                if starts or along(b) - along(a) > 5.5 * max(a.size, b.size):
                    runs.append((part, vertical))
                    part = []
                part.append(b)
            runs.append((part, vertical))
    return rejoined(runs)


def rejoined(runs):
    """Put a mark that was cut off back at the head of its column.

    The two triangles look much the same either way up, so the pieces tell
    which end of a column comes first.
    """
    for mark, vertical in list(runs):
        if not vertical or len(mark) != 1 or mark[0].name not in "▲△":
            continue
        c = mark[0]
        options = []
        for run, down in runs:
            items = [k for k in run if k.name in HAND]
            if not down or run is mark or not items or {"▲", "△"} & {k.name for k in run}:
                continue
            rot = sum(k.rot for k in items) * 2 > len(items)
            head = run[-1] if rot else run[0]
            ahead = c.y - head.y if rot else head.y - c.y
            if abs(head.x - c.x) < 0.42 * max(head.size, c.size) and 0 < ahead < 2.6 * max(head.size, c.size):
                options.append((ahead, rot, run))
        if len(options) == 1:
            _, rot, run = options[0]
            for k in (c, *(k for k in run if k.name == "other")):
                k.rot = rot
            joined = [*run, c] if rot else [c, *run]
            runs = [(joined, True) if r is run else (r, d) for r, d in runs if r is not mark]
    return runs


def wrapped(runs):
    """Second rows of hands that are too long for one, by the id of the first."""
    found = {}
    level = [(run[::-1] if run[0].rot else run) for run, vertical in runs if not vertical and len({c.rot for c in run}) == 1]
    for first in level:
        m = LINE.fullmatch(spell(first)[0])
        if not m or not m["word"] or not m["items"]:
            continue
        head = next(c for c in first if c.name in HAND)
        for run in level:
            c = run[0]
            down = (head.y - c.y if c.rot else c.y - head.y) / head.size
            if c.rot == head.rot and 0.8 < down < 2 and abs(c.x - head.x) < 0.4 * head.size and ITEMS.fullmatch(spell(run)[0]):
                found[id(first[0])] = run
    return found


def spell(run):
    text = ""
    weak = 1.0
    for c in run:
        text += "?" if c.name in ("other", "coord", *COORDS) else c.name
        weak = min(weak, c.p)
        for d in getattr(c, "count", []):
            text += d.name
            weak = min(weak, d.p)
    return text, weak


def named(run, vertical):
    """First piece after an owner and a player name, and whether a gap marks it."""
    along = [c.y if vertical else c.x for c in run]
    steps = np.abs(np.diff(along))
    text = "".join("?" if len(c.name) > 1 else c.name for c in run)
    m = LABEL.match(text)
    if not m.end() and (late := re.search("持ち?駒", text)) and not set(text[: late.start()]) & set(HAND + "▲△先後上下手攻受方玉"):
        # A problem number may stand in line with the hand.
        tail = LINE.fullmatch(text[late.start() :])
        return (late.end() + (tail.start("items") - late.end() + late.start() if tail["items"] else 0), True) if tail else (None, True)
    if not m.end() or len(run) < 3 or any(getattr(c, "count", None) for c in run):
        return None, True
    for i in range(m.end() + 1, len(run)):
        size = max(run[i].size, run[i - 1].size)
        # Piece images under a caption are much larger than its print.
        if run[i].size > 1.2 * np.median([c.size for c in run[:i]]):
            continue
        # The mark may stand apart from the name as well.
        inside = steps[1 if m["mark"] and i > 2 else 0 : i - 1]
        usual = min(np.median(inside), np.median(steps))
        if steps[i - 1] > max(1.3 * usual, 1.25 * size) and ITEMS.fullmatch(text[i:]):
            return i, True
    # Without a gap, a piece at the end of the name cannot be told apart.
    if vertical and m["mark"]:
        for i in range(m.end() + 3, len(run)):
            # Moves such as △七二金 and captions look similar.
            if ITEMS.fullmatch(text[i:]) and not set(text[m.end() : i]) & set(HAND + DIGITS + "持駒手まで図"):
                return i, False
    return None, True


def gap(run, vertical):
    """Widest step between hand pieces and counts, in character sizes.

    A missed character would otherwise shorten the hand silently.
    """
    items = [c for c in run if c.name in HAND or c.name in DIGITS or c.name in "×枚つ、"]
    if any(getattr(c, "count", None) for c in run) or len(items) < 2:
        return 0
    at = sorted(c.y if vertical else c.x for c in items)
    return max(b - a for a, b in zip(at, at[1:])) / np.median([c.size for c in items])


def uneven(run, vertical):
    """Whether some pieces stand further apart than others.

    An overlooked count leaves room between two pieces that would
    otherwise touch, and the shortened hand would still read well.
    """
    items = [c for c in run if c.name in HAND or c.name in DIGITS or c.name in "×枚つ、"]
    if any(getattr(c, "count", None) for c in run):
        return False
    items.sort(key=lambda c: c.y if vertical else c.x)
    steps = [abs(b.y - a.y if vertical else b.x - a.x) for a, b in zip(items, items[1:]) if a.name in HAND and b.name in HAND]
    return len(steps) > 1 and max(steps) > 1.3 * min(steps)


def unread_ink(canvas, chars):
    """Glyph-sized marks outside the board that no detection covers."""
    paper = cv2.medianBlur(canvas, 61)
    ink = (cv2.absdiff(canvas, paper) > 45).astype(np.uint8)
    a, b = int(MARGIN * CELL) - 4, int((MARGIN + 9) * CELL) + 5
    ink[a:b, a:b] = 0
    count, _, stats, centres = cv2.connectedComponentsWithStats(ink)
    marks = []
    for (_, _, w, h, area), (x, y) in zip(stats[1:], centres[1:]):
        # Rules and frames are longer than a digit, dust is smaller.
        x, y = x / CELL - MARGIN, y / CELL - MARGIN
        glyph = 0.13 * CELL <= max(w, h) <= CELL and area >= 0.007 * CELL * CELL
        # Digits are narrow, so their neighbour must not count as covered.
        if glyph and not any(
            abs(c.y - y) < 0.52 * c.size + 0.03
            and abs(c.x - x) < (0.3 if c.name in "0123456789" else 0.52) * c.size + 0.03
            for c in chars
        ):
            marks.append((x, y))
    return marks


def missed(run, vertical, marks):
    """Whether an unread mark sits where a count would be."""
    items = [c for c in run if c.name in HAND]
    items += [d for c in run for d in [c, *getattr(c, "count", [])] if d.name in DIGITS]
    unit = np.median([c.size for c in run])
    return any(
        abs(x - c.x) < 1.35 * unit and abs(y - c.y) < (1.35 if vertical else 0.9) * unit
        for c in items
        for x, y in marks
    )


def pieces_on(chars):
    """Occupied squares as (row, column) -> (piece, upside down, score)."""
    board = {}
    for c in chars:
        col, row = int(np.floor(c.x)), int(np.floor(c.y))
        if 0 <= col < 9 and 0 <= row < 9 and max(abs(c.x - col - 0.5), abs(c.y - row - 0.5)) < 0.36:
            if (row, col) not in board or board[row, col][2] < c.p:
                board[row, col] = (c.name, c.rot, c.p)
    return board


def contrast(canvas, c):
    """Darkness of a character's strokes against its surroundings."""
    r = max(3, int(c.size * CELL * 0.5))
    x, y = (int(round((v + MARGIN) * CELL)) for v in (c.x, c.y))
    patch = canvas[max(0, y - r) : y + r + 1, max(0, x - r) : x + r + 1]
    if not patch.size:
        return 0.0
    low, middle = np.percentile(patch, (4, 60))
    return float(middle - low)


def numerals(digits):
    """Join adjacent digits into (first digit, members, value)."""
    groups = []
    left = sorted(digits, key=lambda d: (d.x, d.y))
    while left:
        group = [left.pop(0)]
        for d in list(left):
            last = group[-1]
            size = max(last.size, d.size)
            dx, dy = abs(d.x - last.x), abs(d.y - last.y)
            same = (last.name in KANJI) == (d.name in KANJI)
            level = dy < 0.3 * size and dx < 1.05 * size
            stacked = d.name in KANJI and dx < 0.3 * size and dy < 1.25 * size
            if same and (level or stacked):
                group.append(d)
                left.remove(d)
        level = np.ptp([d.x for d in group]) >= np.ptp([d.y for d in group])
        group.sort(key=lambda d: d.x if level else d.y)
        if sum(d.rot for d in group) * 2 > len(group):
            group.reverse()
        text = "".join(d.name for d in group)
        if text == "0":
            # Only 10 ends in zero, so its narrow 1 was missed.
            text = "10"
            group[0].p = min(group[0].p, 0.5)
        groups.append((group, number(text) if re.fullmatch(NUMBER, text) else None))
    return groups


def counted(pieces, digits):
    """Counts for stand pieces: {id(piece): n}, and whether all fit well.

    One stand places every count at the same offset from its piece, which
    tells apart the two neighbours of a count between pieces.
    """
    groups = numerals(digits)
    if not groups or not pieces:
        return {}, True
    unit = float(np.median([c.size for c in pieces]))

    def offsets(group):
        near = []
        for c in pieces:
            d = min(group, key=lambda d: abs(d.x - c.x) + abs(d.y - c.y))
            near.append((d.x - c.x, d.y - c.y, c))
        return sorted(near, key=lambda o: np.hypot(o[0], o[1]))[:4]

    options = [offsets(g) for g, _ in groups]
    best = None
    for x, y, _ in (o for near in options for o in near):
        reach = np.hypot(x, y)
        if reach > 1.7 * unit:
            continue
        picks = [min(near, key=lambda o: np.hypot(o[0] - x, o[1] - y)) for near in options]
        errors = [min(np.hypot(o[0] - x, o[1] - y), 1.5 * unit) for o in picks]
        clash = len(picks) - len({id(o[2]) for o in picks})
        turned = picks[0][2].rot
        # Counts normally follow their piece in its own reading direction.
        before = max(x if turned else -x, 0) + max(y if turned else -y, 0) * 0.5
        cost = sum(errors) / len(errors) + 0.45 * reach + 0.3 * before + 2 * unit * clash
        if best is None or cost < best[0]:
            best = cost, picks, errors, clash
    if best is None:
        return {}, True
    _, picks, errors, clash = best
    counts = {}
    sure = not clash
    for (_, value), pick, error in zip(groups, picks, errors):
        if error > 0.9 * unit:
            continue
        if value is None:
            sure = False
            continue
        sure &= error < 0.55 * unit
        counts[id(pick[2])] = value
    return counts, sure


def tally(pieces, digits):
    """Hand shown by the pieces of a stand and whether the counts fit."""
    counts, fits = counted(pieces, digits)
    hand = {}
    for c in pieces:
        hand[c.name] = hand.get(c.name, 0) + counts.get(id(c), 1)
    return hand, fits


def variants(stand):
    """Hands that result from leaving out some of the doubtful characters."""
    clear = tally(stand.pieces, stand.digits)[1]
    doubtful = [c for c in stand.pieces + stand.digits if c.p < SURE or (not clear and c.name in DIGITS)]
    doubtful = sorted(doubtful, key=lambda c: c.p)[:6]
    found = []
    for k in range(1, len(doubtful) + 1):
        for drop in combinations(doubtful, k):
            keep = lambda group: [c for c in group if all(c is not d for d in drop)]
            hand, fits = tally(keep(stand.pieces), keep(stand.digits))
            if fits and hand not in found:
                found.append(hand)
    return found


def piles(stand):
    """Kinds shown as overlapping images, which are easily miscounted."""
    close = lambda a, b: a is not b and a.name == b.name and np.hypot(a.x - b.x, a.y - b.y) < 0.85 * a.size
    return {a.name for a in stand.pieces for b in stand.pieces if close(a, b)}


@dataclass
class Stand:
    """Bare pieces beside the board that belong to one player."""

    pieces: list
    digits: list
    split: bool = False

    @property
    def rot(self):
        return sum(c.rot for c in self.pieces) * 2 > len(self.pieces)

    @property
    def at(self):
        return float(np.mean([c.x for c in self.pieces])), float(np.mean([c.y for c in self.pieces]))


def stands(chars, canvas):
    """Group the loose pieces around the board into at most two stands."""
    outside = [c for c in chars if not (-0.1 < c.x < 9.1 and -0.1 < c.y < 9.1)]
    pieces = [c for c in outside if c.name in HAND and c.p > 0.3]
    others = [c for c in outside if c.name not in HAND and c.name not in DIGITS and c.name not in "×枚、"]

    def adjoins(c, o):
        # A neighbour of similar size on the same line makes it a word.
        return (
            0.65 < o.size / c.size < 1.55
            and min(abs(o.x - c.x), abs(o.y - c.y)) < 0.25 * c.size
            and max(abs(o.x - c.x), abs(o.y - c.y)) < 1.15 * c.size
        )

    # Owner badges sit right next to a stand without being part of a sentence.
    words = [c for c in others if c.p > (0.15 if c.name == ":" else 0.5) and c.name not in "先後上下手攻受方▲△"]
    loose = [c for c in outside if c.name in DIGITS]
    # A mark followed by a number starts a move such as ▲7六歩.
    marks = [c for c in outside if c.name in "▲△"]
    words += [d for d in loose if any(adjoins(d, m) for m in marks)]
    loose = [d for d in loose if all(d is not w for w in words)]
    for word in words:
        joined = [c for c in loose if adjoins(c, word)]
        words += joined
        loose = [c for c in loose if all(c is not j for j in joined)]
    words += [d for d in outside if d.name in DIGITS[10:] and not_a_count(d, outside)]
    in_text = lambda c: any(adjoins(c, w) for w in words)
    pieces = [c for c in pieces if c.size > 0.36 and not in_text(c)]
    if canvas is not None and pieces:
        board = [contrast(canvas, c) for c in chars if 0 < c.x < 9 and 0 < c.y < 9 and c.name in PIECES and c.p > 0.8]
        full = np.median(board) if len(board) > 3 else 0
        # Interfaces show the kinds not in hand as pale pieces.
        pieces = [c for c in pieces if contrast(canvas, c) > 0.45 * full]
    if not pieces:
        return []
    size = np.median([c.size for c in pieces])
    pieces = [c for c in pieces if c.size > 0.6 * size]

    def region(c):
        if not -0.1 < c.x < 9.1 and -0.6 < c.y < 9.6:
            return "left" if c.x < 0 else "right"
        return "above" if c.y < 0 else "below"

    groups = {}
    turned = any(c.rot for c in pieces) and not all(c.rot for c in pieces)
    for c in pieces:
        groups.setdefault((region(c), c.rot and turned), []).append(c)
    found = []
    for (where, _), group in groups.items():
        if where in ("left", "right") and len(group) > 1:
            # Both stands may share one side, one above the other.
            group.sort(key=lambda c: c.y)
            steps = [b.y - a.y for a, b in zip(group, group[1:])]
            i = int(np.argmax(steps))
            lone = not any(g is not group and k[0] != where for k, g in groups.items())
            if lone and not turned and steps[i] > 2.2 * size and group[i].y < 4.5 < group[i + 1].y and group[0].y < 2:
                # A stand with an empty slot looks the same, so this is a guess.
                found += [Stand(group[: i + 1], [], split=True), Stand(group[i + 1 :], [], split=True)]
                continue
        found.append(Stand(group, []))
    if len(found) > 2:
        # Join parts that lie on the same side of the board or face alike.
        merged = {}
        for s in found:
            merged.setdefault(s.rot if turned else far(s), []).append(s)
        found = [Stand([c for s in part for c in s.pieces], []) for part in merged.values()]
    for d in outside:
        if d.name in DIGITS and d.p > 0.3 and all(d is not w for w in words):
            near = min(found, key=lambda s: min(np.hypot(c.x - d.x, c.y - d.y) for c in s.pieces))
            if min(np.hypot(c.x - d.x, c.y - d.y) for c in near.pieces) < 1.9 * size and d.size < 1.3 * size:
                near.digits.append(d)
    return found


def far(stand):
    x, y = stand.at
    return y < 4.5 if 0 < x < 9 else x < 0


def place(found):
    """Which stands belong to the far player: [(stand, far, sure)]."""
    if len(found) == 2 and found[0].rot != found[1].rot:
        return [(s, s.rot, True) for s in found]
    if len(found) == 2:
        a, b = found
        same = (a.at[0] < 0) == (b.at[0] < 0) and all(-0.6 < s.at[1] < 9.6 for s in found)
        flags = [a.at[1] < b.at[1], b.at[1] <= a.at[1]] if same else [far(a), far(b)]
        return [(s, f, flags[0] != flags[1] and not s.split) for s, f in zip(found, flags)]
    # An upright piece on the far side may be either player's.
    return [(s, s.rot, s.rot == far(s) or s.rot) for s in found]


def badges(chars):
    """Free-standing 先手 and 後手 written across, as (owner, first character)."""
    found = []
    loose = [c for c in chars if not (0 < c.x < 9 and 0 < c.y < 9) and c.p > 0.5]
    for c in loose:
        if c.name not in "先後" or c.rot:
            continue
        line = [o for o in loose if o is not c and abs(o.y - c.y) < 0.3 * c.size and 0 < o.x - c.x < 2.6 * c.size]
        line.sort(key=lambda o: o.x)
        # 先手番 tells whose turn it is, not whose side.
        if len(line) == 1 and line[0].name == "手" and line[0].x - c.x < 1.4 * c.size:
            found.append(({"先": "b", "後": "w"}[c.name], c))
    return found


def crowded(stand, chars):
    """Whether the stand holds something that was not counted in."""
    own = {id(c) for c in stand.pieces + stand.digits}
    unit = np.median([c.size for c in stand.pieces])
    xs, ys = [c.x for c in stand.pieces], [c.y for c in stand.pieces]
    level = 0 < stand.at[0] < 9
    for c in chars:
        if id(c) in own or c.name in "先後上下手攻受方▲△" or -0.1 < c.x < 9.1 and -0.1 < c.y < 9.1:
            continue
        close = any(np.hypot(c.x - o.x, c.y - o.y) < 1.2 * unit for o in stand.pieces)
        # A piece-sized unknown in line with the stand may be a piece.
        across = (min(ys) - 0.4 < c.y < max(ys) + 0.4) if level else (min(xs) - 0.4 < c.x < max(xs) + 0.4)
        along = min(np.hypot(c.x - o.x, c.y - o.y) for o in stand.pieces) < 3 * unit
        if (close and c.p > 0.3) or (across and along and c.size > 0.8 * unit):
            return True
    return False


def interpret(chars, canvas=None, small=None):
    """Assign parsed hands to both sides, holding anything uncertain."""
    sides = {"b": Side(), "w": Side()}
    parsed = []
    suspicious = []
    labels = []
    used = set()
    marks = unread_ink(canvas, chars) if canvas is not None else []
    numbers = coordinates(chars)
    for c in chars:
        if c.name in COORDS and all(c is not n for n in numbers):
            # Away from the rows of coordinates it is an ordinary number.
            c.name = c.name[1]
    runs = lines(chars)
    tails = wrapped(runs)
    upright = [run for run, vertical in runs if vertical and not any(c.rot for c in run) and re.match("持ち?駒", spell(run)[0])]
    # Two columns that stand the same way up tell the players apart by side.
    pair = {run[0].x < 0 for run in upright} == {True, False}
    for run, vertical in runs:
        turned = sum(c.rot for c in run) * 2 > len(run)
        ordered = run[::-1] if turned else run
        if not vertical and re.search("駒ち?持", spell(ordered)[0]):
            # Prewar horizontal text runs from right to left.
            ordered = ordered[::-1]
        text, weak = spell(ordered)
        tail = tails.get(id(ordered[0]), [])
        if tail:
            text, weak = text + spell(tail)[0], min(weak, spell(tail)[1])
        m = LINE.fullmatch(text)
        cut, clear = (None, True) if m else named(ordered, vertical)
        if cut:
            label = LABEL.match(text)
            m = LINE.fullmatch((label[0] or "持駒") + text[cut:])
        near = "far" if turned else "near"
        if not turned and not vertical and run[0].y < 0:
            near = "far"
        if pair and run[0].x < 0 and any(run is u for u in upright):
            near = "far"
        if m and not (m["mark"] or m["owner"] or m["word"]):
            # Bare pieces are left to the stands.
            m = m if m["none"] == "なし" else None
            if not m:
                continue
        if m:
            owner = {"▲": "b", "△": "w"}.get(m["mark"]) or OWNERS.get(m["owner"])
            if cut and not owner and (late := re.search("|".join(OWNERS), text[:cut])):
                owner = OWNERS[late[0]]
            part = ordered[cut:] if cut else ordered
            if not cut and m["items"] and len(text) == len(ordered) + len(tail):
                part = ordered[m.start("items") :]
            # The print of a label matters less than that of the hand.
            items = [c for c in part if c.name in HAND or c.name in DIGITS or c.name == "other"]
            if m["items"] and items and weak > 0.5:
                weak = min(d.p for c in items for d in [c, *getattr(c, "count", [])])
            if m["none"] and weak > 0.5 and len(text) == len(ordered):
                weak = min(c.p for c in ordered[m.start("none") :] if c.name != "other")
            # A list that ends in a comma goes on somewhere.
            blot = bool(m["items"]) and (not clear or text.endswith("、") or any(gap(p, vertical) > 1.85 or uneven(p, vertical) or missed(p, vertical, marks) for p in (part, tail) if p))
            part = [*part, *tail]
            parsed.append((m, text, 0 if blot and weak >= SURE else weak, owner, near, {id(c) for c in part}, {id(c) for c in ordered} - {id(c) for c in part}))
            used |= {id(c) for c in [*run, *tail]} | {id(d) for c in run for d in getattr(c, "count", [])}
        else:
            label = LABEL.fullmatch(text)
            if label and label["mark"] and len(run) == 1:
                continue  # an icon may resemble a lone mark
            if label and (label["owner"] or label["mark"]):
                owner = {"▲": "b", "△": "w"}.get(label["mark"]) or OWNERS[label["owner"]]
                labels.append((owner, run))
            elif label is None and (head := LABEL.match(text)) and (head["owner"] or head["mark"]) and set(text[head.end() :]) <= {"?"}:
                labels.append(({"▲": "b", "△": "w"}.get(head["mark"]) or OWNERS[head["owner"]], run))
            elif SIGN.search(text) or (vertical and LABEL.match(text)[0] and re.search(f"[{HAND}]", text)):
                suspicious.append((text, near))
    names = badges(small or chars)
    # Sente's label on the far side means the diagram is seen from gote.
    places = {(owner, near) for _, _, _, owner, near, *_ in parsed if owner}
    flip = ("b", "far") in places and not places & {("b", "near"), ("w", "far")}
    seen = turned_board(numbers)
    if seen is None and small:
        seen = turned_board(coordinates(small))
    if seen is None:
        kings = [c for c in chars if c.name == "玉" and 0 < c.x < 9 and 0 < c.y < 9]
        # Problems show the king of the defender, who sits on the far side.
        if len(kings) == 1 and kings[0].rot and kings[0].p >= SURE and kings[0].p_rot >= SURE:
            seen = False
    # Without numbers or labels the direction would be a guess.
    lost = not places and seen is None
    # Beside the board the near player is on the right, else below.
    near_end = lambda c: bool(c.y > 4.5 if 0 < c.x < 9 else c.x > 9)

    def told(ends):
        usual, turned = {("b", True), ("w", False)} & ends, {("b", False), ("w", True)} & ends
        return None if bool(usual) == bool(turned) else bool(turned)

    named_ends = told({(owner, near_end(c)) for owner, c in names})
    if not places:
        flip = seen
        if flip is None:
            flip = named_ends if named_ends is not None else told({(owner, near_end(run[0])) for owner, run in labels})
        lost = flip is None
        flip = bool(flip)
    elif seen is not None:
        read_ends = told({(owner, near == "near") for owner, near in places})
        lost = read_ends is not None and read_ends != seen
        # A lone label at the turned end agrees with the numbers.
        flip = flip or read_ends is True and seen
    # Two witnesses that disagree leave the direction open.
    lost |= named_ends is not None and named_ends != flip
    for m, text, weak, owner, near, members, label in sorted(parsed, key=lambda p: not p[0]["word"]):
        side = sides[owner or ("w" if (near == "far") != flip else "b")]
        if "持" in side.text and not m["word"] and "?" in text:
            continue  # a player's name may end in the character of a piece
        if side.status != "absent":
            side.status, side.reason = "hold", f"複数の候補: {side.text} / {text}"
            continue
        side.text, side.sure = text, weak == 0 or weak >= SURE
        side.status = "rest" if m["rest"] else "read"
        for k, n in re.findall(ITEM, m["items"] or ""):
            side.hand[k] = side.hand.get(k, 0) + number(n)
        if weak < SURE:
            side.status, side.reason = "hold", f"低い確信度 {weak:.2f}" if weak else STAIN
        run = [c for c in chars if id(c) in members]
        pieces = [c for c in run if c.name in HAND]
        digits = [c for c in chars if c.name in DIGITS and id(c) not in label and all(c is not n for n in numbers) and any(np.hypot(c.x - k.x, c.y - k.y) < 1.5 * k.size for k in pieces)]
        shown, fits = tally(pieces, digits)
        if digits and fits and pieces and not any(c.name in DIGITS or getattr(c, "count", None) for c in run) and min(d.p for d in digits) >= SURE:
            # Counts stand below or beside the pieces instead of in the text.
            shown, side.hand = side.hand, shown
        side.others.append(shown)
    loose = [c for c in chars if id(c) not in used and c not in numbers]
    # A diagram that spells out 持駒 does so for both players.
    if any(m["word"] and s.status != "absent" for m, *_ in parsed for s in sides.values()):
        loose = []
    second = [c for c in small or [] if not any(c is n for n in coordinates(small))] if loose else []
    again = {is_far: s for s, is_far, _ in place(stands(second, canvas))}
    for stand, is_far, sure in place(stands(loose, canvas)):
        side = sides["w" if is_far != flip else "b"]
        hand, fits = tally(stand.pieces, stand.digits)
        text = "台:" + "".join(k + (str(n) if n > 1 else "") for k, n in hand.items())
        if side.status != "absent":
            if side.hand != hand:
                side.others.append(hand)
                if side.text[:1] in "▲△" and not side.hand.keys() & hand.keys():
                    # A stray mark can split a stand in two.
                    side.others.append(side.hand | hand)
                side.status, side.reason = "hold", f"複数の候補: {side.text} / {text}"
            continue
        side.text, side.hand, side.status = text, hand, "read"
        side.others = variants(stand)
        side.sure = all(c.p >= SURE for c in stand.pieces)
        side.piled = piles(stand)
        if is_far in again:
            side.others += [tally(again[is_far].pieces, again[is_far].digits)[0], *variants(again[is_far])]
        weak = min(c.p for c in [*stand.pieces, *stand.digits])
        if not sure:
            side.status, side.reason = "hold", UNOWNED
        elif not fits:
            side.status, side.reason = "hold", "枚数の対応が不明"
        elif weak < SURE:
            side.status, side.reason = "hold", f"低い確信度 {weak:.2f}"
        elif side.piled:
            side.status, side.reason = "hold", "重なった駒"
        elif crowded(stand, loose):
            side.status, side.reason = "hold", "駒台に不明な文字"
        elif missed(stand.pieces + stand.digits, True, marks):
            side.status, side.reason = "hold", STAIN
    if lost and any(s.text.startswith("台:") for s in sides.values()):
        for side in sides.values():
            side.adrift = True
    for text, near in suspicious:
        key = "w" if (near == "far") != flip else "b"
        for k in (key, "b", "w"):
            if sides[k].status == "absent":
                sides[k] = Side("hold", {}, text, "解釈できない文字列")
                break
    return sides, flip


# Pieces that the stronger player goes without, from two pieces upwards.
SMALL_HANDICAPS = [dict(香=1), dict(角=1), dict(飛=1), dict(飛=1, 香=1), dict(香=2)]
HANDICAPS = [dict(飛=1, 角=1), dict(飛=1, 角=1, 香=2), dict(飛=1, 角=1, 香=2, 桂=1), dict(飛=1, 角=1, 香=2, 桂=2),
             dict(飛=1, 角=1, 香=2, 桂=2, 銀=2), dict(飛=1, 角=1, 香=2, 桂=2, 銀=2, 金=2)]  # fmt: skip


def exact(hands, board, without={}, strict=False):
    """Whether the board and both hands hold every piece exactly once."""
    left = {k: n - without.get(k, 0) for k, n in dict(MAX, 玉=2).items()}
    unsure = {}
    for name, _, p in board.values():
        kind = BASE.get(name, name)
        left[kind] = left.get(kind, 0) - 1
        # Promoted minor pieces look much like 金, and vary between fonts.
        if p < SURE or name in "全圭杏":
            unsure[kind] = unsure.get(kind, 0) + 1
    for hand in hands:
        for k, n in hand.items():
            left[k] -= n
    if strict:
        return not any(left.values())
    # The kind of a doubtful piece on the board may be off, its presence not.
    return sum(left.values()) == 0 and all(n >= 0 or -n <= unsure.get(k, 0) for k, n in left.items())


def topped_up(b, w, board):
    """Hands with the size of one pile taken from the total.

    Only the pile can be short: every other kind is complete already.
    """
    found = []
    for side, other in ((b, w), (w, b)):
        for k in side.piled - other.piled:
            for hand in (side.hand, *side.others):
                for n in range(2, MAX[k] + 1):
                    grown = hand | {k: n}
                    pair = (grown, other.hand) if side is b else (other.hand, grown)
                    if other.sure and exact(pair, board, strict=True) and pair not in found:
                        found.append(pair)
    return found


def full_pawns(b, w, board):
    """Hands with a second digit for the pawns taken from the total.

    Problems may list all that is left for the defender. If every other kind
    is complete, one digit of the pawns has been missed.
    """
    left = missing((b.hand, w.hand), board)
    kings = left.pop("玉", 0)
    short = left.pop("歩", 0)
    if kings not in (0, 1) or short <= 0 or any(left.values()):
        return []
    found = []
    for side, other in ((b, w), (w, b)):
        n = side.hand.get("歩", 0)
        if len(side.hand) >= 4 and 0 < n < 10 <= n + short and str(n) in str(n + short):
            grown = side.hand | {"歩": n + short}
            found.append((grown, other.hand) if side is b else (other.hand, grown))
    return found


def missing(hands, board):
    """What the board and both hands lack of the full set."""
    left = dict(MAX, 玉=2)
    for name, *_ in board.values():
        kind = BASE.get(name, name)
        left[kind] = left.get(kind, 0) - 1
    for hand in hands:
        for k, n in hand.items():
            left[k] -= n
    return left


def settle(sides, board):
    """Pick the only combination of readings that makes 40 pieces."""
    if any(s.status == "rest" or s.reason == UNOWNED for s in sides.values()):
        return False
    b, w = sides["b"], sides["w"]
    pairs = list(product([b.hand, *b.others], [w.hand, *w.others]))
    fits = []
    # Two missing pieces may simply be unread, so they settle nothing.
    blank = not (b.text or w.text)
    # Two doubts at once could cancel each other.
    sure = all(k.sure for k in (b, w))
    clean = all(s.status == "read" or s.reason == STAIN for s in (b, w))
    for without in ({}, *HANDICAPS[1 - clean :]):
        if blank and 0 < sum(without.values()) < 6:
            continue
        if not fits:
            # Handicaps come in many sizes, so there only counts are in doubt.
            same = [pair for pair in pairs if all(h.keys() == m.keys() for h, m in zip(pair, pairs[0]))]
            options = same if without else pairs
            fits = [pair for pair in options if exact(pair, board, without, True)]
            fits = pairs[:1] if pairs[0] in fits else fits
            if not fits and sure:
                fits = [pair for pair in options if exact(pair, board, without)]
    if not fits and not blank:
        fits = topped_up(b, w, board) or full_pawns(b, w, board)
    if any(pair != fits[0] for pair in fits[1:]) or not fits:
        return False
    for side, hand in zip((b, w), fits[0]):
        if side.status != "read" or side.hand != hand:
            side.status, side.hand, side.inferred = "read", hand, True
    return True


def audit(sides, board):
    """Check the piece totals; returns the pieces left over, or None."""
    left = balance(sides, board)
    for side in sides.values():
        if side.adrift and side.status == "read":
            side.status, side.reason = "hold", UNTURNED
    return left


def balance(sides, board):
    """Check the piece totals; returns the pieces left over, or None.

    Totals that come to exactly 40 also settle doubtful readings, since a
    misread piece or count would have to be cancelled by another one.
    """
    settled = settle(sides, board)
    left = dict(MAX)
    unknown = 0
    kings = 0
    for name, _, p in board.values():
        name = BASE.get(name, name)
        kings += name == "玉"
        if name in left:
            left[name] -= 1
        if p < SURE or not (name in left or name == "玉"):
            unknown += 1
    for side in sides.values():
        for k, n in side.hand.items():
            left[k] -= n
    if settled:
        return None if unknown else left

    def hold(reason, kinds):
        for side in sides.values():
            if side.status == "read":
                side.status, side.reason = "hold", f"{reason} {kinds}"

    for side in sides.values():
        if side.status == "read" and any(n > MAX[k] for k, n in side.hand.items()):
            side.status, side.reason = "hold", "駒数の超過"
    # Each unclear square may be misread, so it can account for one piece.
    if -sum(n for n in left.values() if n < 0) > unknown:
        hold("駒数の超過", {k: -n for k, n in left.items() if n < 0})
    # Ordinary games keep all 40 pieces, so a shortfall means a missed count.
    # Handicaps drop only 飛角桂香, and problems may use fewer pieces.
    texts = "".join(side.text for side in sides.values())
    short = {k: n for k, n in left.items() if n > 0}
    if short in HANDICAPS and all(s.status == "read" for s in sides.values()):
        short = {}
    if "上手" in texts or "下手" in texts:
        short = {k: n for k, n in short.items() if k not in "飛角桂香"}
    problem = re.search("攻方|受方|玉方", texts)
    # One missed count makes one kind short. Many kinds at once mean that the
    # diagram shows only a part of the board.
    cut_off = re.search("歩[1-9](?![0-9])", texts) and short.get("歩", 0) > 8
    if "台:" not in texts and not cut_off:
        if len(short) >= 3:
            short = {}
        # A handicap lacks kinds that neither hand holds, so no count is missing.
        held = {k for side in sides.values() for k in side.hand}
        lacking = {k: n for k, n in short.items() if k in "飛角桂香" and k not in held}
        if lacking in [*SMALL_HANDICAPS, *HANDICAPS]:
            short = {k: n for k, n in short.items() if k not in lacking}
    if kings == 1 and set(short) == {"歩"} and any(len(s.hand) >= 4 and 0 < s.hand.get("歩", 0) < 10 for s in sides.values()):
        hold("駒数の不足", short)
    both = all(s.status == "read" for s in sides.values()) or "台:" in texts
    # Bare pieces have no label to vouch for them, so they need the full count.
    slack = 0 if "台:" in texts else unknown
    if kings == 2 and both and not problem and sum(short.values()) > slack:
        hold("駒数の不足", short)
    return None if unknown else left


def decide(chars, canvas, small, closer):
    """Interpret and check a diagram, with a closer look where that fails.

    `closer` gives the characters around the board at the larger scale, which
    keeps small print apart. It replaces the first reading only if it leaves
    no doubt. Where the totals prove nothing, both readings have to agree.
    """
    second = [replace(c) for c in chars]
    sides, flip = interpret(chars, canvas, small)
    board = pieces_on(chars)
    left = audit(sides, board)
    doubtful = any(s.status == "hold" for s in sides.values())
    if doubtful or left is None or any(left.values()):
        outside = [replace(c) for c in closer()]
        second = [c for c in second if 0 < c.x < 9 and 0 < c.y < 9] + outside
        other, view = interpret(second, canvas, None)
        rest = audit(other, pieces_on(second))
        # Print too small for the first reading leaves no trace in it.
        doubtful |= any(s.status == "absent" and other[k].status != "absent" for k, s in sides.items())
        written = any(s.text and not s.text.startswith("台:") for s in other.values())
        if doubtful and written and all(s.status != "hold" for s in other.values()):
            return other, view, board, rest, second
        for k, side in sides.items():
            differs = other[k].status != "absent" and other[k].sure and other[k].hand and side.hand != other[k].hand
            if side.status == "read" and differs and view == flip:
                side.others.append(other[k].hand)
                side.status, side.reason = "hold", "拡大すると読みが変わる"
    return sides, flip, board, left, chars


def read(net, image, corners=None):
    if corners is None:
        boards = find_boards(image)
        if not boards:
            return None
        centre = np.array(image.shape[1::-1]) / 2
        good = [b for b in boards if b[0] > 0.9 * boards[0][0]]
        corners = min(good, key=lambda b: np.linalg.norm(b[1].mean(0) - centre))[1]
    printed = corners
    image, corners = completed(image, corners)
    canvas = normalise(image, corners)
    chars = characters(net, canvas)
    small = None
    if np.linalg.norm(corners[1] - corners[0]) / 9 > CELL * 1.15:
        small = enlarged(net, image, corners)
        chars = combine(chars, small)
    sides, flip, board, left, chars = decide(chars, canvas, small, lambda: small or enlarged(net, image, corners))
    return dict(sides=sides, flip=flip, board=board, left=left, chars=chars, canvas=canvas, corners=printed)


def load(path):
    if str(path).endswith(".onnx"):
        import onnxruntime

        session = onnxruntime.InferenceSession(path)
        return lambda x: session.run(None, {"image": x})[0]
    import torch

    from model import Detector

    net = Detector()
    net.load_state_dict(torch.load(path, map_location="cpu"))
    net.eval()

    def run(x):
        with torch.inference_mode():
            return net(torch.from_numpy(x)).numpy()

    return run
