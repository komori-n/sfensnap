"""Random diagrams normalised to the board, labelled per character.

The canvas spans SPAN cells with the board origin at MARGIN cells, so every
sample shares the geometry that the reader produces after board detection.
"""

from functools import lru_cache
from pathlib import Path
import random

import cv2
import numpy as np
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

import bitmap
import pieces

CELL = 40
MARGIN = 3.5
SPAN = 16
SIZE = CELL * SPAN

PIECES = "歩香桂銀金角飛玉と杏圭全馬龍"
DIGITS = "一二三四五六七八九十0123456789"
WORDS = "持駒ちなし無残りべすてつ先後上下手攻受方図はま▲△:×枚、"
# Rank and file numbers carry their value, which fixes the orientation.
COORDS = [f"c{n}" for n in range(1, 10)]
CLASSES = ["", "coord", "other", *PIECES, *DIGITS, *WORDS, *COORDS]
INDEX = {c: i for i, c in enumerate(CLASSES)}
ALIAS = {"王": "玉", "竜": "龍", "☗": "▲", "☖": "△", "▼": "▲", "▽": "△", "ナ": "な", "シ": "し"}
# An equals sign after 持駒 is a separator like the colon.
ALIAS |= {"＝": ":", "=": ":", "‖": ":", "∥": ":"}
ALIAS |= {chr(0xFF10 + d): str(d) for d in range(10)} | {"：": ":", "x": "×", "・": "、", ",": "、", "，": "、"}
KANJI = "〇一二三四五六七八九"
LONG = dict(
    歩="歩兵", 香="香車", 桂="桂馬", 銀="銀将", 金="金将", 角="角行", 飛="飛車",
    玉="玉将", と="と金", 杏="成香", 圭="成桂", 全="成銀", 馬="龍馬", 龍="龍王",
)  # fmt: skip
MAX = dict(飛=2, 角=2, 金=4, 銀=4, 桂=4, 香=4, 歩=18)
BASE = dict(と="歩", 杏="香", 圭="桂", 全="銀", 馬="角", 龍="飛")
NOISE = (
    "成打同右左直寄引不変化参考例題第問解答局面譜棋将玉方詰手番目次作者年月日有利"
    "戦法囲美濃矢倉穴熊居飛車振中央攻防急所好形悪受けたのをにがでともるいうえおかきくさこそ"
    "あらよれわんやゆめみひふへほぬねアイウエオカキクケコサシスセソタチツテトナニマミムメモラリルレロンー"
    "ABCDEabcdefgmnoprst.,、。・「」（）()【】〔〕%/-歩金銀桂香角飛一二三四五六七八九1234567890１２３４５６７８９"
)
# Every common kanji may appear in captions; none may pass for a hand.
COMMON = "".join(
    bytes((a, b)).decode("cp932", "ignore")
    for a in range(0x88, 0x98) for b in range(0x40, 0xFD) if b != 0x7F
)  # fmt: skip
NEAR = "詰協力特待時侍拘将棋指駆駐騎駄馴験王主生全金針鉄余会合令命香番春昔音者杏否呑柱杜枝杖佳圭往住先生光洗失矢左右千干平牛毛乎午飛気風角用甲再肉歩走足渉少銀鋭録根限龍竜馬鳥"
# Promoted pieces bear a more and more cursive 金; type stands in for it.
PRINTED = dict(圭="今", 杏="仝", と="个")
CURSIVE = str(Path("data") / "fonts" / "cursive" / "liujianmaocao.ttf")
FONTS = sorted(map(str, (Path("data") / "fonts").glob("*.ttf")))


@lru_cache(maxsize=80)
def face(font, size):
    path, _, weight = font.partition("#")
    face = ImageFont.truetype(path, size)
    if weight:
        face.set_variation_by_axes([int(weight)])
    return face


@lru_cache(maxsize=6000)
def glyph(font, size, text, bold, crisp=False):
    if font in bitmap.FAMILIES:
        return bitmap.draw(font, bitmap.nearest(font, size), text)
    mask = Image.new("L", (size * 2 + 4, size * 2 + 4))
    draw = ImageDraw.Draw(mask)
    # Old programs drew characters without grey edges, which drops thin strokes.
    draw.fontmode = "1" if crisp else "L"
    draw.text(
        (size + 2, size + 2), text, font=face(font, size), fill=255, anchor="mm",
        stroke_width=bold,
    )  # fmt: skip
    return mask


def sway(mask, seed):
    """Bend the strokes smoothly, the same way for a whole diagram."""
    a = np.asarray(mask)
    size = a.shape[0]
    bends = np.random.default_rng(seed).normal(0, 0.035 * size / 2, (2, 5, 5)).astype(np.float32)
    dx, dy = (cv2.resize(b, (size, size), interpolation=cv2.INTER_CUBIC) for b in bends)
    y, x = np.mgrid[:size, :size].astype(np.float32)
    return Image.fromarray(cv2.remap(a, x + dx, y + dy, cv2.INTER_LINEAR))


def bend(image, seed):
    """Vary the lettering and shade of a piece image, alike for a diagram."""
    a = np.asarray(image)
    rng = np.random.default_rng(seed)
    h, w = a.shape[:2]
    moves = rng.normal(0, 0.018 * h, (2, 5, 5)).astype(np.float32)
    dx, dy = (cv2.resize(m, (w, h), interpolation=cv2.INTER_CUBIC) for m in moves)
    y, x = np.mgrid[:h, :w].astype(np.float32)
    a = cv2.remap(a, x + dx, y + dy, cv2.INTER_LINEAR)
    if rng.random() < 0.4:
        op = cv2.erode if rng.random() < 0.5 else cv2.dilate
        a[..., :3] = op(a[..., :3], np.ones((2, 2), np.uint8))
    shade = 255 * (a[..., :3] / 255.0) ** rng.uniform(0.6, 1.6)
    return Image.fromarray(np.dstack([shade.astype(np.uint8), a[..., 3]]))


@lru_cache(maxsize=None)
def coverage(path):
    with TTFont(path, lazy=True) as font:
        return frozenset(font.getBestCmap())


def supports(font, char):
    if font in bitmap.FAMILIES:
        return bitmap.supports(font, char)
    return ord(char) in coverage(font.partition("#")[0])


def pick_font(rng, fonts=FONTS):
    font = rng.choice(fonts)
    if any(k in font for k in ("notosans", "notoserif", "murecho", "mplus1code")):
        # Variable fonts default to their thinnest weight.
        font += f"#{rng.choice([300, 400, 400, 500, 700, 700])}"
    return font


class Scene:
    def __init__(self, rng, large=False):
        self.rng = rng
        self.c = rng.choice([48, 56, 64, 80] if large else [12, 14, 18, 22, 26, 32, 40, 48, 64])
        self.crisp = not large and rng.random() < 0.3
        if self.crisp:
            self.c = rng.randint(15, 28)
        self.h = self.c * rng.choice([1, 1, 1, rng.uniform(1, 1.14)])
        self.font = pick_font(rng)
        # Labels and counts are often set apart from the pieces.
        self.text_font = self.font if rng.random() < 0.5 else pick_font(rng)
        if self.crisp:
            dots = next(f for f in FONTS if "dotgothic" in f)
            self.font, self.text_font = (dots if rng.random() < 0.5 else f for f in (self.font, self.text_font))
            if rng.random() < 0.5:
                # Text dot by dot has few sizes, so the cells must suit them.
                self.c = rng.randint(15, 24)
                self.font = rng.choice(list(bitmap.FAMILIES))
                self.text_font = self.font if rng.random() < 0.7 else rng.choice(list(bitmap.FAMILIES))
        self.brush = rng.choice([f for f in FONTS if any(k in f for k in ("yuji", "kaisei", "klee", "antique", "shippori", "notoserif", "zenold"))])
        # Pieces are often lettered by hand, unlike any font.
        self.sway = rng.getrandbits(30) if rng.random() < 0.4 else 0
        self.bold = int(self.c >= 32 and rng.random() < 0.12)
        self.paper = (255, 255, 255)
        self.ink = (0, 0, 0)
        # Fonts draw the piece-shaped mark from slender to nearly square.
        self.shape = rng.choice([(-0.62, 0.62, 0.85), (rng.uniform(-0.75, -0.3), rng.uniform(0.55, 0.9), rng.uniform(0.75, 0.95))])
        kind = rng.random()
        if kind < 0.3:
            v = rng.randint(200, 250)
            self.paper = (v, v - rng.randint(0, 20), v - rng.randint(0, 60))
            self.ink = (rng.randint(0, 80),) * 3
        elif kind < 0.42:
            self.paper = (rng.randint(210, 255), rng.randint(165, 215), rng.randint(90, 150))
        elif kind < 0.45:
            self.paper, self.ink = (rng.randint(10, 50),) * 3, (rng.randint(200, 255),) * 3
        self.im = Image.new("RGB", (round(SPAN * self.c), round(SPAN * self.h)), self.paper)
        self.draw = ImageDraw.Draw(self.im)
        self.around = None
        if rng.random() < 0.35:
            self.surround()
        self.labels = []
        self.boxes = []

    def fit(self, size, font=None):
        """The size in which a character appears, which bitmaps limit."""
        font = font or self.text_font
        return bitmap.nearest(font, size * self.c) / self.c if font in bitmap.FAMILIES else size

    def surround(self):
        """Give the area around the board a colour or picture of its own."""
        rng = self.rng
        shade = rng.choice([rng.randint(0, 60), rng.randint(0, 60), rng.randint(60, 140), rng.randint(200, 255)])
        self.around = tuple(min(255, max(0, shade + rng.randint(-15, 15))) for _ in range(3))
        w, h = self.im.size
        a = np.full((h, w, 3), self.around, np.float32)
        if rng.random() < 0.25:
            noise = np.random.default_rng(rng.getrandbits(32)).normal(0, rng.uniform(15, 60), (rng.randint(4, 24), rng.randint(4, 24), 1))
            a += cv2.resize(noise.astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)[..., None]
        self.im.paste(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)))
        # The panel may leave the numbers on either side of its edge.
        self.edge = rng.choice([0, 0.05, rng.uniform(0.3, 0.8)])
        corners = [*self.px(-self.edge, -self.edge), *self.px(9 + self.edge, 9 + self.edge)]
        self.draw.rectangle(corners, fill=self.paper)

    def tone(self, x, y):
        """Ink that shows at a place."""
        if self.around is None or max(-x, x - 9, -y, y - 9) < self.edge:
            return self.ink
        return (240, 240, 240) if sum(self.around) < 380 else (20, 20, 20)

    def px(self, x, y):
        return round((x + MARGIN) * self.c), round((y + MARGIN) * self.h)

    def claim(self, x0, y0, x1, y1):
        """Reserve an area for optional text, unless something is there."""
        if any(x0 < b[2] and x1 > b[0] and y0 < b[3] and y1 > b[1] for b in self.boxes):
            return False
        self.boxes.append((x0, y0, x1, y1))
        return True

    def label(self, x, y, size, name, rot):
        if -MARGIN < x < SPAN - MARGIN and -MARGIN < y < SPAN - MARGIN:
            self.labels.append((x, y, size, INDEX[name], int(rot)))
            half = size * 0.6
            if not (0 < x < 9 and 0 < y < 9):
                self.boxes.append((x - half, y - half, x + half, y + half))

    def ink_text(self, x, y, size, text, rot, color=None, squash=None, font=None, halo=None):
        font = font or self.font
        if not supports(font, text[0]):
            font = next((f for f in FONTS if supports(f, text[0])), FONTS[0] if font in bitmap.FAMILIES else font)
        n = max(6 if size > 0.2 else 4, round(size * self.c))
        if font in bitmap.FAMILIES and n < 9:
            font = next(f for f in FONTS if "dotgothic" in f)
        mask = glyph(font, n, text, self.bold, self.crisp)
        if font == self.brush and self.sway and n > 13:
            mask = sway(mask, self.sway)
        if squash:
            shape = round(mask.width * squash[0]), round(mask.height * squash[1])
            mask = mask.resize(shape, Image.Resampling.NEAREST if self.crisp else Image.Resampling.BICUBIC)
        if rot:
            mask = mask.transpose(Image.Transpose.ROTATE_180)
        px, py = self.px(x, y)
        if halo:
            wide = max(1, round(self.c / 24))
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)):
                self.im.paste(halo, (px - mask.width // 2 + dx * wide, py - mask.height // 2 + dy * wide), mask)
        self.im.paste(color or self.tone(x, y), (px - mask.width // 2, py - mask.height // 2), mask)

    def char(self, x, y, size, ch, rot, color=None, name=None, squash=None, halo=None):
        """Draw one character and label it with its canonical class."""
        name = name or ALIAS.get(ch, ch)
        if ch in "▲△☗☖":
            self.mark(x, y, size, ch, rot)
        elif ch != " ":
            self.ink_text(x, y, size, ch, rot, color, squash, font=self.text_font, halo=halo)
        if ch != " ":
            self.label(x, y, size, name if name in INDEX else "other", rot)

    def mark(self, x, y, size, ch, rot):
        s = size * 0.42
        if ch in "☗☖":
            top, shoulder, foot = self.shape
            pts = [(0, -1), (shoulder, top), (foot, 0.9), (-foot, 0.9), (-shoulder, top)]
        else:
            pts = [(0, -0.9), (0.95, 0.75), (-0.95, 0.75)]
        k = -s if rot else s
        pts = [self.px(x + a * k, y + b * k) for a, b in pts]
        if ch in "▲☗":
            self.draw.polygon(pts, fill=self.tone(x, y))
        else:
            self.draw.line([*pts, pts[0], pts[1]], fill=self.tone(x, y), width=max(1, self.c // 24))

    def ghost(self, x, y, name, rot, style, grow):
        """A faint placeholder for a piece that is not in hand."""
        before, kept = self.im.copy(), len(self.labels)
        boxes = len(self.boxes)
        self.piece(x, y, name, rot, style, grow=grow)
        self.im.paste(Image.blend(before, self.im, self.rng.uniform(0.08, 0.35)))
        del self.labels[kept:], self.boxes[boxes:]

    def sprite(self, x, y, name, rot, style, grow):
        """A piece from a set of images."""
        images = pieces.sprites()[style["set"]]
        if name == "玉" and style["king"] == "王":
            name = "玉2"
        # Some programs turn the image round, shadow and all.
        turn = rot and style["spin"]
        image = images[name, int(rot and not turn)]
        tall = max(8, round(style["tall"] * grow * self.c))
        image = image.resize((max(6, round(image.width * tall / image.height)), tall), Image.Resampling.BOX if self.crisp else Image.Resampling.LANCZOS)
        if turn:
            image = image.transpose(Image.Transpose.ROTATE_180)
        if style["bend"] and tall > 20:
            image = bend(image, style["bend"])
        px, py = self.px(x, y)
        self.im.paste(image, (px - image.width // 2, py - image.height // 2), image)
        share = 0.95 if style["set"] == "simple_kanji" else 0.68
        self.label(x, y, style["tall"] * grow * share, name[0], rot)

    def piece(self, x, y, name, rot, style, color=None, grow=1):
        """A board or stand piece in the diagram's piece style."""
        rng = self.rng
        if style["set"]:
            self.sprite(x, y, name, rot, style, grow)
            return
        if style["wood"]:
            k = -0.46 * grow if rot else 0.46 * grow
            pts = [(0, -1), (0.62, -0.72), (0.86, 0.95), (-0.86, 0.95), (-0.62, -0.72)]
            pts = [self.px(x + a * k, y + b * k) for a, b in pts]
            if style["thick"]:
                # Light falls from above, whichever way the piece points.
                dx, dy = (round(v * grow * self.c) for v in style["thick"])
                self.draw.polygon([(a + dx, b + dy) for a, b in pts], fill=style["shade"])
            self.draw.polygon(pts, fill=style["wood"], outline=style["edge"])
        ink = color or (self.ink if not style["wood"] else (20, 10, 0))
        size = style["size"] * grow
        font = self.brush if style["wood"] else None
        if style["two"]:
            step = size * 0.27
            for ch, d in zip(LONG[name] if name != "玉" else style["king2"], (-step, step)):
                self.ink_text(x, y + (-d if rot else d), size * 0.56, ch, rot, ink, font=font)
        elif name in "杏圭全" and style["narrow"]:
            part = style["part"]
            for ch, share, d in zip(LONG[name], (part, 1 - part), (part / 2 - 0.5, part / 2)):
                shift = -d * size if rot else d * size
                if style["narrow"] == "side":
                    self.ink_text(x + shift, y, size * 0.95, ch, rot, ink, (share, 1))
                else:
                    self.ink_text(x, y + shift, size * 0.95, ch, rot, ink, (1, share))
        else:
            ch = {"玉": style["king"] if rng.random() < 0.7 else "玉", "龍": style["dragon"]} | style["printed"]
            if style["wood"] and name == "杏" and style["cursive"]:
                self.ink_text(x, y, size, "金", rot, ink, font=CURSIVE)
            else:
                self.ink_text(x, y, size, ch.get(name, name), rot, ink, font=font)
        self.label(x, y, size, name, rot)


def deal(rng):
    """Random board and hands that never exceed the full set of pieces."""
    pool = [k for k, n in MAX.items() for _ in range(n)]
    rng.shuffle(pool)
    dense = rng.random()
    on_board = int(38 * dense) if rng.random() < 0.6 else rng.randint(0, 14)
    promoted = {v: k for k, v in BASE.items()}
    board = {}
    squares = rng.sample(range(81), on_board + 2)
    kings = rng.choice([2, 2, 2, 1, 0])
    for side in range(kings):
        board[squares.pop()] = ("玉", bool(side))
    for k in pool[:on_board]:
        if k in promoted and rng.random() < 0.35:
            k = promoted[k]
        board[squares.pop()] = (k, rng.random() < 0.5)
    rest = pool[on_board:]
    hands = [{}, {}]
    for side in (0, 1):
        quantity = rng.choice([0, 1, 1, 2, 2, 3, 4, 6, 9, 14])
        if rng.random() < 0.12:
            # Two-digit pawns are rare in uniform draws.
            quantity, rest = quantity + 9, sorted(rest, key=lambda k: k != "歩")
        for k in rest[:quantity]:
            hands[side][k] = hands[side].get(k, 0) + 1
        rest = rest[quantity:]
        rng.shuffle(rest)
    if rng.random() < 0.15:
        hands[rng.random() < 0.5] = {}
    return board, [{k: h[k] for k in MAX if k in h} for h in hands]


def number_kanji(n):
    return ("十" if n > 9 else "") + (KANJI[n % 10] if n % 10 else "")


def spell(rng, hand, style, side):
    items = ""
    order = list(hand)
    if rng.random() < 0.1:
        order.reverse()
    for k in order:
        n = hand[k]
        if style == "repeat" and n < 5:
            items += k * n
        elif n == 1 and style != "one":
            items += k
        elif style in ("times", "sheets"):
            digits = str(n) if rng.random() < 0.75 else number_kanji(n)
            items += k + ("×" + digits if style == "times" else digits + "枚")
        elif style in ("arabic", "wide", "one"):
            digits = str(n)
            if style == "wide":
                digits = "".join(chr(0xFF10 + int(d)) for d in digits)
            items += k + digits
        else:
            items += k + number_kanji(n)
            if style == "tsu" and n < 10:
                items += "つ"
        if style != "repeat" and rng.random() < 0.12:
            items += rng.choice(" 、・,")
    if not hand:
        if rng.random() < 0.3:
            items = rng.choice(["残り全部", "残りすべて", "残り駒全部", "残り全て", "残り"])
        else:
            items = rng.choice(["なし", "なし", "なし", "ナシ", "無し", "無"])
    return items


# Set before the items of a hand, which may differ in print from its label.
ITEMS = "\u2063"
OWNED = ("先手", "後手", "上手", "下手", "攻方", "受方", "玉方")


def phrase(rng, hands, side, column=False, named=False):
    style = rng.choice(["kanji", "kanji", "kanji", "arabic", "arabic", "wide", "one", "repeat", "tsu", "times", "sheets"])
    items = spell(rng, hands[side], style, side)
    marks = rng.choice(["▲△", "▲△", "☗☖", "☗☖", "▲▽", ("", "")])
    owner = rng.choice(["先手後手", "先手後手", "下手上手", "攻方受方", "攻方玉方", "        ", "    "])
    owner = owner[side * 2 : side * 2 + 2].strip()
    if owner and rng.random() < 0.08:
        owner = "".join(rng.choice(NOISE[:60]) for _ in range(rng.randint(2, 4)))
    word = rng.choice(["持駒", "持駒", "持駒", "持ち駒", "持ち駒", "", "", "の持駒", "持"])
    if column and marks[side] and rng.random() < 0.2:
        # Player names replace the usual label.
        latin = "abcdefghijklmnopqrstuvwyzABCDEFGHJKLMNPRSTUVWYZ_"
        pool = rng.choice([COMMON, COMMON, NOISE[60:140], latin, latin])
        word, owner = "", "".join(rng.choice(pool) for _ in range(rng.randint(2, 6)))
        owner += rng.choice(["", "", "九段", "八段", "竜王", "名人"])
    if named and not marks[side] and owner[:2] not in OWNED:
        owner = ["先手", "後手"][side]
    if items == "なし" and rng.random() < 0.2:
        return ITEMS + items
    gap = rng.choice(["", " ", " ", "  ", "    ", "：", "＝" if word else " "])
    return marks[side] + owner + rng.choice(["", " "]) * bool(owner and word) + word + gap + ITEMS + items


def write(scene, text, x, y, size, direction, rot, pitch=1.0, small=1.0, optional=False):
    """Lay out text from (x, y); direction is a unit vector in cells."""
    dx, dy = direction
    if optional:
        run, half = length(text, size, pitch), size * 0.6
        ends = sorted((x, x + dx * run)), sorted((y, y + dy * run))
        if not scene.claim(ends[0][0] - half * abs(dy), ends[1][0] - half * abs(dx), ends[0][1] + half * abs(dy), ends[1][1] + half * abs(dx)):
            return
    at = 0.5
    grow, spread, bold, font = 1, 1, scene.bold, scene.text_font
    pair = ""
    # Columns give Latin letters either their own height or a full square.
    loose = dy and scene.rng.random() < 0.5
    if dy and text.endswith("なし") and scene.rng.random() < 0.15:
        # A column may hold the two characters side by side.
        text, pair = text[:-2], text[-2:]
    for i, ch in enumerate(text):
        if ch == ITEMS:
            if scene.rng.random() < 0.2:
                grow = scene.rng.uniform(1, 1.35)
                spread = scene.rng.choice([1, 1.15, 1.4]) * grow
                scene.bold = scene.rng.choice([bold, bold + 1])
                scene.text_font = pick_font(scene.rng)
            continue
        half = ch.isascii() or ch in "、"
        advance = 0.8 if half and loose and ch.isalpha() else 0.55 if half else 1
        digit = ch in KANJI + "十" or "０" <= ch <= "９" or ch.isdigit()
        s = size * (small if digit and i else 1) * grow
        advance *= spread
        at += (advance - 1) / 2
        # Text rows use physical pixels, so correct for non-square cells.
        scene.char(
            x + dx * at * size * pitch,
            y + dy * at * size * pitch * scene.c / scene.h,
            s, "‖" if ch in "＝=" and dy else ch, rot,
        )  # fmt: skip
        at += (advance + 1) / 2
    if pair:
        wide = scene.rng.uniform(0.5, 1)
        for ch, d in zip(pair, (-0.45, 0.45)):
            shift = (-d if rot else d) * wide * size * grow
            scene.char(x + shift, y + dy * at * size * pitch * scene.c / scene.h, size * grow, ch, rot, squash=(wide, 1))
    scene.bold, scene.text_font = bold, font


def length(text, size, pitch):
    return sum(0 if ch == ITEMS else 0.55 if ch.isascii() or ch == "、" else 1 for ch in text) * size * pitch


def digits_beside(scene, hand, x, y, size, rot, mark):
    """One piece per row with a small count beside it."""
    step = -1 if rot else 1
    if mark:
        scene.char(x, y, size, mark, rot)
        y += step * size * 1.1
    for k, n in hand.items():
        scene.char(x, y, size, k, rot)
        if n > 1:
            for j, d in enumerate(str(n)):
                scene.char(x + step * size * (0.72 + 0.4 * j), y, size * 0.6, d, rot)
        y += step * size * 1.1


def tally(scene, n, x, y, size, rot, style):
    """A count beside or on a piece image."""
    text = style["times"] + str(n)
    if style["badge"]:
        r = size * (0.42 + 0.27 * (len(text) - 1))
        box = [*scene.px(x - r, y - size * 0.6), *scene.px(x + r, y + size * 0.6)]
        shape = scene.draw.ellipse if style["round"] else scene.draw.rectangle
        shape(box, fill=style["badge"], outline=scene.ink if style["badge"] == "#ffffff" else style["ring"])
    color = "white" if style["badge"] and style["badge"] != "#ffffff" else style["count"]
    halo = None
    if style["halo"] and not style["badge"]:
        color, halo = ("black", "white") if style["halo"] == "white" else ("white", "black")
    step = -1 if rot else 1
    for j, ch in enumerate(text):
        shift = (j - (len(text) - 1) / 2) * size * 0.58 if style["badge"] else j * size * 0.58
        scene.char(x + step * shift, y, size, ch, rot, color, halo=halo)


def stand(scene, hand, near, rot, style):
    """Piece images with counts, as in playing software."""
    rng = scene.rng
    level = style["level"]
    order = list(MAX) if style["slots"] else list(hand)
    if style["reverse"]:
        order.reverse()
    size = style["scale"]
    lanes = style["lanes"]
    # Repeated images take room, so spread them over a wider pitch.
    wide = style["copies"] and any(hand.values())
    rows = -(-len(order) // lanes)
    room = 8.8 if level else 8.6
    along = min((1.75 if level else 1.12) * size * (1.3 if wide and level else 1), room / max(1, rows))
    across = size * (1.05 if level else 1.45)
    start = style["start"] * max(0, 9 - along * rows)
    depth = across * lanes
    lift = style["coords"] if near != level else 0
    if level:
        base = 9 + lift + rng.uniform(0.05, 0.6) if near else -lift - rng.uniform(0.05, 0.6) - depth
        box = [0, base, 9, base + depth]
    else:
        base = 9 + lift + rng.uniform(0.05, 0.4) if near else -rng.uniform(0.1, 0.4) - depth
        box = [base, start if style["slots"] else 0, base + depth, 9]
    if style["box"]:
        corners = [*scene.px(box[0], box[1]), *scene.px(box[2], box[3])]
        scene.draw.rectangle(corners, fill=style["stand"], outline=style["rim"])
    if style["heading"]:
        text = style["heading"][0 if near != style["flip"] else 1]
        if level:
            write(scene, text, 0 if near else 5, box[3] + 0.5 if near else box[1] - 0.5, 0.5, (1, 0), False, optional=True)
        elif near and start > 1:
            write(scene, text, base, start - 0.5, 0.45, (1, 0), False, optional=True)
    if level and style["emblem"] and start == 0 and along * rows < 8:
        # The free end of a tray holds the player's badge or picture.
        end = 8.5 if near or not style["mirror"] else 0.5
        if rng.random() < 0.5:
            icon(scene, end, base + across / 2, size * 0.95)
        else:
            r = size * 0.5
            box = [*scene.px(end - r, base + across / 2 - r), *scene.px(end + r, base + across / 2 + r)]
            shade = rng.choice(["#404040", "#ffffff", "#a03030", "#808080"])
            scene.draw.ellipse(box, fill=shade, outline=scene.ink)
            for j, ch in enumerate("先手" if near != style["flip"] else "後手"):
                scene.char(end + (j - 0.5) * size * 0.4, base + across / 2, size * 0.4, ch, False, "black" if shade == "#ffffff" else "white")
    turned = rot and not style["faceup"]
    flip = turned and not style["upright"]
    sign = -1 if flip else 1
    for i, k in enumerate(order):
        n = hand.get(k, 0)
        a, b = start + (i // lanes + 0.5) * along, base + (i % lanes + (0.5 if level else 0.38)) * across
        if not near and style["mirror"]:
            a = 9 - a
        x, y = (a - 0.3 * size * sign, b) if level else (b, a)
        if not n:
            if style["ghosts"]:
                scene.ghost(x, y, k, turned, style, size)
            continue
        if style["copies"] and (n < (4 if lanes > 1 or not level else 7) or style["dense"]):
            step = min(0.75 * size, (along if level else across) / (n + 1), style["overlap"] * size)
            step = max(step, 0.24 * size)
            for j in range(n) if style["over"] else reversed(range(n)):
                scene.piece(x + (j - (n - 1) / 2) * step, y, k, turned, style, grow=size)
            continue
        scene.piece(x, y, k, turned, style, grow=size)
        if n > 1 or style["ones"]:
            dx, dy = style["offset"]
            tally(scene, n, x + sign * dx * size, y + sign * dy * size, style["digit"] * size, flip, style)


def icon(scene, x, y, size):
    """A round or square emblem that is no character."""
    rng = scene.rng
    fill, ink = rng.sample([(30, 30, 30), (240, 240, 240), (150, 150, 150), (90, 130, 190), (200, 110, 80)], 2)
    around = lambda a, b, r, k=1.0: [*scene.px(x + (a - r) * size, y + (b - r * k) * size), *scene.px(x + (a + r) * size, y + (b + r * k) * size)]
    rng.choice([scene.draw.ellipse, scene.draw.ellipse, scene.draw.rectangle])(around(0, 0, 0.5), fill=fill, outline=ink)
    for _ in range(rng.randint(1, 5)):
        a, b, r = rng.uniform(-0.3, 0.3), rng.uniform(-0.3, 0.3), rng.uniform(0.03, 0.18)
        if rng.random() < 0.5:
            scene.draw.ellipse(around(a, b, r, rng.uniform(0.5, 1)), fill=ink)
        else:
            c, d = rng.uniform(-0.35, 0.35), rng.uniform(-0.35, 0.35)
            scene.draw.line([scene.px(x + a * size, y + b * size), scene.px(x + c * size, y + d * size)], fill=ink, width=max(1, scene.c // 16))


def interface(scene):
    """Buttons, clocks and names around the board of a playing app."""
    rng = scene.rng
    for _ in range(rng.randint(1, 7)):
        w, h = rng.uniform(1, 4), rng.uniform(0.45, 1.1)
        side = rng.randrange(4)
        x = [-rng.uniform(w, 3.4), 9 + rng.uniform(0.7, 2.5), rng.uniform(-2, 9), rng.uniform(-2, 9)][side]
        y = [rng.uniform(0, 9), rng.uniform(0, 9), -rng.uniform(h + 0.6, 3.4), 9 + rng.uniform(0.3, 2.8)][side]
        if side == 0:
            w = min(w, -x - 0.1)
        if not scene.claim(x, y, x + w, y + h):
            continue
        shade = rng.choice([(rng.randint(30, 110),) * 3, (rng.randint(180, 245),) * 3, (40, 90, 160), (190, 70, 50)])
        shape = rng.choice([scene.draw.rectangle, scene.draw.rounded_rectangle, None])
        if shape:
            shape([*scene.px(x, y), *scene.px(x + w, y + h)], fill=shade)
        ink = (255, 255, 255) if shape and sum(shade) < 400 else (20, 20, 20)
        size = h * rng.uniform(0.45, 0.7)
        text = rng.choice([
            f"{rng.randint(0, 59)}:{rng.randint(0, 59):02}", f"0:{rng.randint(0, 59):02}:{rng.randint(0, 59):02}",
            f"{rng.randint(1, 150)}手目", "".join(rng.choice(COMMON) for _ in range(rng.randint(2, 6))),
            "".join(rng.choice(NOISE[60:150]) for _ in range(rng.randint(2, 7))), "Player", "先手", "後手", "投了", "▲先手", "△後手",
        ])  # fmt: skip
        if rng.random() < 0.25:
            icon(scene, x + h / 2, y + h / 2, h * 0.8)
            x, w = x + h, w - h
        elif rng.random() < 0.3:
            r = h * 0.35
            cx, cy = x + h / 2, y + h / 2
            scene.draw.ellipse([*scene.px(cx - r, cy - r), *scene.px(cx + r, cy + r)], fill=ink, outline=shade)
            x, w = x + h, w - h
        if size * length(text, 1, 1) < w:
            at = x + size * 0.6
            for ch in text:
                step = 0.55 if ch.isascii() else 1
                scene.char(at, y + h / 2, size, ch, False, ink)
                at += size * step


def hands(scene, hold, flip, style):
    rng = scene.rng
    layout = rng.choices(
        ["vertical", "horizontal", "below", "right", "beside", "stand", "none", "rtl"],
        [28, 13, 15, 7, 13, 30, 4, 4],
    )[0]
    size = rng.uniform(0.33, 0.95) if scene.c > 24 else rng.uniform(0.5, 0.95)
    size = scene.fit(size)
    pitch = rng.uniform(0.98, 1.2) if rng.random() < 0.8 else rng.uniform(0.86, 0.98)
    texts = [phrase(rng, hold, side, layout in ("vertical", "right"), layout in ("below", "right", "rtl")) for side in (0, 1)]
    truth = [{"rest": True} if "残" in t else dict(hold[k]) for k, t in enumerate(texts)]
    small = rng.choice([1, 1, 1, 0.75])
    if rng.random() < 0.18 and layout not in ("stand", "beside"):
        gone = int(rng.random() < 0.85)
        texts[gone], truth[gone] = "", None
    if layout in ("vertical", "horizontal", "beside", "stand"):
        gap = rng.uniform(0.95, 1.6)
        for side in (0, 1):
            text = texts[side]
            far = bool(side) != flip
            if layout == "stand":
                stand(scene, hold[side], not far, far, style)
                truth[side] = dict(hold[side]) or None
            elif layout == "beside":
                mark = rng.choice(["▲△", "☗☖"])[side]
                x = -gap if far else 9 + gap
                start = rng.uniform(0.3, 2.5)
                truth[side] = dict(hold[side])
                size = max(size, 0.55)
                digits_beside(scene, hold[side], x, 9 - start if far else start, size, far, mark)
            else:
                size_ = min(size, 9.6 / max(1, length(text, 1, pitch)))
                run = length(text, size_, pitch)
                start = rng.choice([0, 0, rng.uniform(0, max(0, 9 - run)), max(0, 9 - run)])
                if layout == "vertical":
                    if far:
                        write(scene, text, -gap, 9 - start, size_, (0, -1), True, pitch, small)
                    else:
                        write(scene, text, 9 + gap, start, size_, (0, 1), False, pitch, small)
                elif far:
                    if rng.random() < 0.3:
                        write(scene, text, 9 - start, -gap, size_, (-1, 0), True, pitch, small)
                    else:
                        write(scene, text, start, -gap, size_, (1, 0), False, pitch, small)
                else:
                    write(scene, text, start, 9 + rng.uniform(0.5, 1.4), size_, (1, 0), False, pitch, small)
        if layout == "stand" and rng.random() < 0.4:
            turn = rng.choice(["先手番", "後手番", "先手", "後手", "手番"])
            write(scene, turn, 9.4, rng.uniform(0.5, 1.5), 0.6, (1, 0), False, optional=True)
    elif layout == "rtl":
        # Prewar books set horizontal text from right to left.
        size = min(size, 0.7)
        for side in (0, 1):
            text = texts[side]
            size_ = min(size, 9 / max(1, length(text, 1, pitch)))
            if side and rng.random() < 0.6:
                write(scene, text, rng.uniform(0, 2), -1.1, size_, (1, 0), True, pitch)
            else:
                y = 9 + size * (0.8 + 1.3 * side)
                write(scene, text, 9 - rng.uniform(0, 2), y, size_, (-1, 0), False, pitch)
    elif layout == "below":
        y = 9 + rng.uniform(0.5, 1.0)
        for text in texts if rng.random() < 0.8 else texts[::-1]:
            if text:
                size_ = min(size, 11 / length(text, 1, pitch))
                write(scene, text, rng.choice([0, 0, 0.5]), y, size_, (1, 0), False, pitch, small)
                y += size * rng.uniform(1.15, 1.6)
    elif layout == "right":
        x = 9 + rng.uniform(1.0, 1.5)
        for text in texts:
            size_ = min(size, 9.6 / max(1, length(text, 1, pitch)))
            write(scene, text, x, 0, size_, (0, 1), False, pitch, small)
            x += size * rng.uniform(1.2, 1.6)
    if layout == "none":
        truth = [None, None]
    return layout, truth


def prose(rng, n):
    if rng.random() < 0.2:
        # Problem titles carry a move count that resembles a hand.
        kind = rng.choice(["詰将棋", "協力詰", "協力自玉詰", "最悪自玉詰", "ばか詰", "必至", "安南協力詰", "次の一手", "詰上り", "詰上図", "参考図", "途中図"])
        return kind + rng.choice(["", " "]) + rng.choice([str(rng.randint(1, 99)), KANJI[rng.randint(1, 9)]]) + rng.choice(["手", "手", "手詰", "番"])
    if rng.random() < 0.4:
        move = rng.choice("▲△☗☖") + rng.choice("123456789１２３４５６７８９") + rng.choice("一二三四五六七八九")
        move += rng.choice(PIECES) + rng.choice(["", "成", "打"])
        head = rng.choice(["図は", "第1図は", "【図は", "変化図", "(第2図は", ""])
        return head + move + rng.choice(["まで", "まで", ""]) + rng.choice(["", "】", ")"])
    pool = rng.choices([NOISE, COMMON, NEAR], [4, 4, 2], k=n)
    text = "".join(rng.choice(p) for p in pool)
    if rng.random() < 0.3:
        text += rng.choice("詰図") + rng.choice(["", " "]) + str(rng.randint(1, 60)) + "手"
    return text


def surroundings(scene, layout):
    """Captions and body text that must not be mistaken for hands."""
    rng = scene.rng
    size = rng.uniform(0.4, 0.85)
    if rng.random() < 0.55 and layout not in ("horizontal", "rtl"):
        write(scene, prose(rng, rng.randint(3, 14)), rng.uniform(0, 3), -rng.uniform(1.3, 2.4), size, (1, 0), False, optional=True)
    if rng.random() < 0.35:
        y = 9 + rng.uniform(2.6, 3.0) if layout in ("below", "horizontal", "rtl") else 9 + rng.uniform(0.7, 2)
        write(scene, prose(rng, rng.randint(5, 22)), -rng.uniform(0, 3), y, size * 0.8, (1, 0), False, optional=True)
    if rng.random() < 0.15:
        x = rng.choice([-rng.uniform(2.8, 3.2), 9 + rng.uniform(2.8, 3.2)])
        write(scene, prose(rng, rng.randint(8, 22)), x, -3, size * 0.8, (0, 1), False, optional=True)


def draw_board(scene, board, flip, style):
    rng = scene.rng
    line = max(1, round(scene.c * rng.choice([0.03, 0.05])))
    if rng.random() < 0.35:
        for sq in rng.sample(range(81), rng.choice([1, 1, 2])):
            y, x = divmod(sq, 9)
            fill = rng.choice(["#ffff00", "#ffeb86", "#9cdefe", "#ffb3ab", "#dddddd", "#b86820"])
            scene.draw.rectangle([*scene.px(x, y), *scene.px(x + 1, y + 1)], fill=fill)
    arrow = None
    if rng.random() < 0.08:
        a, b = rng.sample(range(81), 2)
        arrow = [(a % 9 + 0.5, a // 9 + 0.5), (b % 9 + 0.35, b // 9 + 0.65)]
    outer = line * rng.choice([1, 2, 3])
    for j in range(10):
        width = outer if j in (0, 9) else line
        scene.draw.line([scene.px(j, 0), scene.px(j, 9)], fill=scene.ink, width=width)
        scene.draw.line([scene.px(0, j), scene.px(9, j)], fill=scene.ink, width=width)
    if rng.random() < 0.6:
        for x in (3, 6):
            for y in (3, 6):
                px, py = scene.px(x, y)
                r = max(1, round(scene.c * rng.uniform(0.05, 0.1)))
                scene.draw.ellipse([px - r, py - r, px + r, py + r], fill=scene.ink)
    if rng.random() < 0.88:
        size, off = rng.uniform(0.22, 0.7), rng.uniform(0.2, 0.5)
        if scene.c >= 48 and rng.random() < 0.4:
            size, off = rng.uniform(0.13, 0.3), rng.uniform(0.12, 0.3)
        style_x = rng.choice(["123456789", "１２３４５６７８９", KANJI[1:]])
        style_y = rng.choice([KANJI[1:], KANJI[1:], KANJI[1:], "123456789", "abcdefghi"])
        for j in range(9):
            n = j if flip else 8 - j
            scene.char(j + 0.5, -off, size, style_x[n], False, name=COORDS[n])
            n = 8 - j if flip else j
            scene.char(9 + off, j + 0.5, size, style_y[n], False, name=COORDS[n])
    red = rng.random() < 0.15
    if style["wood"] and rng.random() < 0.5:
        # Wood grain under everything drawn later.
        a = np.asarray(scene.im).astype(np.int16)
        waves = np.sin(np.linspace(0, rng.uniform(60, 400), a.shape[1])) * rng.uniform(3, 12)
        scene.im.paste(Image.fromarray(np.clip(a + waves[None, :, None], 0, 255).astype(np.uint8)))
    for sq, (name, white) in board.items():
        y, x = divmod(80 - sq if flip else sq, 9)
        color = "#c01010" if red and name in BASE else None
        scene.piece(x + 0.5, y + 0.5, name, white != flip, style, color)
    if arrow:
        color = rng.choice(["#1265b5", "#d02020", "#208040", "#444444"])
        scene.draw.line([scene.px(*p) for p in arrow], fill=color, width=max(1, scene.c // 14))
        x, y = arrow[1]
        scene.draw.polygon([scene.px(x + a, y + b) for a, b in ((0.15, 0.1), (-0.25, 0.1), (0, -0.25))], fill=color)


ZOOM = 1.6


def degrade(rng, im, labels, large=False, crisp=False):
    a = np.asarray(im)
    nprng = np.random.default_rng(rng.getrandbits(32))
    if not crisp and rng.random() < 0.3:
        a = cv2.GaussianBlur(a, (0, 0), rng.uniform(0.2, 0.028 * a.shape[1] / SPAN))
    if rng.random() < 0.15 and a.shape[1] >= 26 * SPAN:
        op = cv2.erode if rng.random() < 0.5 else cv2.dilate
        a = op(a, np.ones((2, 2), np.uint8))
    if rng.random() < (0.1 if crisp else 0.4):
        q = [cv2.IMWRITE_JPEG_QUALITY, rng.randint(35, 95)]
        a = cv2.imdecode(cv2.imencode(".jpg", a, q)[1], cv2.IMREAD_COLOR)
    a = cv2.cvtColor(a, cv2.COLOR_RGB2GRAY)
    if large:
        # The reader enlarges the strips around the board for small print.
        full = round(SIZE * ZOOM)
        a = cv2.resize(a, (full, full), interpolation=cv2.INTER_AREA if a.shape[1] > full else cv2.INTER_CUBIC)
        x0, y0 = rng.choice([(0, 0), (0, full - SIZE), (full - SIZE, 0), (full - SIZE, full - SIZE)])
        a = a[y0 : y0 + SIZE, x0 : x0 + SIZE]
        labels = [((x + MARGIN) * ZOOM - x0 / CELL - MARGIN, (y + MARGIN) * ZOOM - y0 / CELL - MARGIN, size * ZOOM, cls, rot)
                  for x, y, size, cls, rot in labels]  # fmt: skip
        # Strips end inside the board, a cut that carries no meaning.
        if rng.random() < 0.6:
            keep = round(4 * CELL * ZOOM)
            axis = rng.randrange(2)
            at = (x0, y0)[axis]
            a = a.copy() if axis else a.T.copy()
            if at:
                a[: SIZE - keep] = np.median(a)
            else:
                a[keep:] = np.median(a)
            a = a if axis else np.ascontiguousarray(a.T)
            inside = lambda l: (l[axis] + MARGIN) * CELL > SIZE - keep if at else (l[axis] + MARGIN) * CELL < keep
            labels = [l for l in labels if inside(l)]
    small = a.shape[1] < SIZE
    a = cv2.resize(a, (SIZE, SIZE), interpolation=rng.choice([cv2.INTER_LINEAR, cv2.INTER_CUBIC]) if small else cv2.INTER_AREA)
    turn, zoom = rng.uniform(-0.8, 0.8), rng.uniform(0.99, 1.01)
    m = cv2.getRotationMatrix2D((SIZE / 2, SIZE / 2), turn, zoom)
    m[:, 2] += [rng.uniform(-2, 2), rng.uniform(-2, 2)]
    a = cv2.warpAffine(a, m, (SIZE, SIZE), borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
    if rng.random() < 0.3:
        a += nprng.normal(0, rng.uniform(2, 14), a.shape)
    if rng.random() < 0.2:
        a += np.linspace(-1, 1, SIZE)[None, :] * rng.uniform(-35, 35)
    if rng.random() < 0.2:
        # The reader pads small images with their median shade.
        shade = float(np.median(a))
        left, right, top, bottom = (int(rng.uniform(0, 3.3) * CELL) if rng.random() < 0.6 else 0 for _ in range(4))
        x0, x1, y0, y1 = left, SIZE - right, top, SIZE - bottom
        if all(x0 < (l[0] + MARGIN) * CELL < x1 and y0 < (l[1] + MARGIN) * CELL < y1 for l in labels):
            kept = a[y0:y1, x0:x1].copy()
            a[:] = shade
            a[y0:y1, x0:x1] = kept
    if rng.random() < 0.08:
        # Edges cut off by a screenshot.
        n = rng.randint(1, 70)
        a[:, SIZE - n :] = rng.choice([0, 255, 230])
        labels = [l for l in labels if (l[0] + MARGIN) * CELL < SIZE - n]
    out = []
    for x, y, size, cls, rot in labels:
        x, y = m @ [(x + MARGIN) * CELL, (y + MARGIN) * CELL, 1]
        if 4 < x < SIZE - 4 and 4 < y < SIZE - 4:
            out.append((x, y, size * CELL, cls, rot))
    return np.clip(a, 0, 255).astype(np.uint8), out


def sample(seed, describe=False):
    rng = random.Random(seed)
    large = not describe and rng.random() < 0.3
    scene = Scene(rng, large)
    board, hold = deal(rng)
    flip = rng.random() < 0.25
    wood = rng.random() < 0.35
    dark = scene.ink[0] > 128
    tone = rng.randint(200, 250)
    style = dict(
        wood=(tone, tone - rng.choice([25, 25, rng.randint(40, 90)]), rng.randint(50, 170)) if wood else None,
        edge=(rng.randint(60, 160),) * 3,
        two=rng.random() < (0.5 if wood else 0.12),
        size=rng.uniform(0.6, 0.75) if wood else rng.uniform(0.62, 0.95),
        narrow=rng.choice([None, None, "side", "stack"]), part=rng.choice([0.5, rng.uniform(0.3, 0.5)]),
        thick=rng.choice([None, (rng.uniform(0, 0.05), rng.uniform(0.03, 0.09))]), shade=(rng.randint(40, 170),) * 3,
        king=rng.choice("玉王"), king2=rng.choice(["玉将", "王将"]), dragon=rng.choice("龍竜"),
        stand=(rng.randint(200, 255), rng.randint(170, 230), rng.randint(90, 200)) if dark or rng.random() < 0.7 else (255, 255, 255),
        rim=rng.choice([None, scene.ink]), box=dark or rng.random() < 0.65, ones=rng.random() < 0.35, ring=rng.choice([None, "#ffffff", "#c0c0c0"]), halo=rng.choice([None, None, None, "white", "black"]),
        level=rng.random() < 0.4, slots=rng.random() < 0.4, lanes=1,
        ghosts=rng.random() < 0.4, round=rng.random() < 0.6, overlap=rng.uniform(0.35, 0.95), reverse=rng.random() < 0.25,
        scale=rng.uniform(0.6, 1.0), start=rng.choice([0, 0, 1, rng.random()]), coords=rng.uniform(0.4, 0.8),
        upright=rng.random() < 0.5, mirror=rng.random() < 0.6, faceup=False, copies=rng.random() < 0.2, flip=flip,
        times=rng.choice(["", "", "", "×", "x"]), badge=rng.choice([None, None, None, "#c02020", "#204080", "#303030", "#ffffff"]),
        count=rng.choice([(0, 0, 0), (0, 0, 0), (40, 40, 40), (180, 0, 0)]), digit=rng.uniform(0.3, 0.7), emblem=rng.random() < 0.3, dense=rng.random() < 0.5, over=rng.random() < 0.5,
        offset=rng.choice([(0.72, 0), (0.72, 0.15), (0.62, 0.28), (0.7, -0.2), (0.48, -0.42), (0.5, 0.42), (0.4, 0.42), (0.42, -0.45), (rng.uniform(0.8, 1.1), rng.uniform(-0.4, 0.45))]),
        heading=rng.choice([None, None, ("先手", "後手"), ("▲先手", "△後手"), ("先手の持駒", "後手の持駒")]),
    )  # fmt: skip
    style["lanes"] = rng.choice([1, 1, 2, 3]) if not style["level"] else rng.choice([1, 1, 1, 2])
    if style["level"] or style["lanes"] == 1:
        style["scale"] = min(1, style["scale"] * 1.1)
    elif style["lanes"] == 3:
        style["scale"] = min(0.72, style["scale"])
    if scene.around:
        style["box"] = True
        if wood:
            v = rng.randint(20, 240)
            style["stand"] = (v, max(0, v - rng.randint(0, 40)), max(0, v - rng.randint(0, 80)))
            if v < 130:
                style["count"] = (250, 250, 250)
    style["printed"] = {k: v for k, v in PRINTED.items() if k != "と" or rng.random() < 0.6} if not wood and rng.random() < 0.12 else {}
    if style["printed"]:
        style["two"], style["narrow"] = False, None
    style["cursive"] = rng.random() < 0.4
    style["bend"] = rng.getrandbits(30) + 1 if rng.random() < 0.7 else 0
    style["set"] = None
    if wood and rng.random() < 0.5:
        style["set"] = rng.choice([k for k in pieces.sprites() if k != "simple_kanji"])
    elif not wood and not dark and rng.random() < 0.05:
        style["set"] = "simple_kanji"
    style["tall"], style["spin"] = rng.uniform(0.8, 1), rng.random() < 0.3
    draw_board(scene, board, flip, style)
    layout, truth = hands(scene, hold, flip, style)
    if layout == "stand" and rng.random() < 0.5 or rng.random() < 0.05:
        interface(scene)
    else:
        surroundings(scene, layout)
    image, labels = degrade(rng, scene.im, scene.labels, large, scene.crisp)
    if describe:
        return image, labels, dict(layout=layout, truth=truth, flip=flip, board=board, cell=scene.c)
    return image, labels


if __name__ == "__main__":
    import sys
    import time

    begin = time.time()
    tiles = [sample(i)[0] for i in range(12)]
    print((time.time() - begin) / 12, "s/sample")
    rows = [np.hstack(tiles[i : i + 4]) for i in range(0, 12, 4)]
    cv2.imwrite(sys.argv[1], np.vstack(rows))
