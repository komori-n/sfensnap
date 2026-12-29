"""Freely licensed piece images, for lettering that no font here has.

`python tools/pieces.py` gathers them into data/pieces/sprites.npz. The sets
by sunfish-shogi are CC0. Those from Lishogi are CC BY 4.0, by
Ka-hu, Little-Mage and CouchTomato87.
"""

from functools import lru_cache
from pathlib import Path
import io
import zipfile

import numpy as np
from PIL import Image

ROOT = Path("data") / "pieces"
TALL = 160
NAMES = dict(
    pawn="歩", lance="香", knight="桂", silver="銀", gold="金", bishop="角", rook="飛", king="玉", king2="玉2",
    prom_pawn="と", prom_lance="杏", prom_knight="圭", prom_silver="全", horse="馬", dragon="龍",
)  # fmt: skip
CODES = dict(FU="歩", KY="香", KE="桂", GI="銀", KI="金", KA="角", HI="飛", OU="玉", GY="玉2", TO="と", NY="杏", NK="圭", NG="全", UM="馬", RY="龍")
ZIPS = ["hitomoji", "hitomoji_dark", "hitomoji_gothic", "hitomoji_gothic_dark", "hitomoji_wood", "futamoji"]
SETS = ["simple_kanji", "kanji_red_wood", "kanji_light", "kanji_brown", "1kanji_3d"]


def collect():
    """{set/side/name: RGBA image}, where side 1 points down."""
    import cairosvg

    found = {}
    for name in ZIPS:
        with zipfile.ZipFile(ROOT / f"{name}.zip") as archive:
            for item in archive.namelist():
                folder, _, file = item.rpartition("/")
                side, _, piece = file.removesuffix(".png").partition("_")
                if folder.rpartition("/")[2] == name and side in ("black", "white") and piece in NAMES:
                    found[f"{name}/{int(side == 'white')}/{NAMES[piece]}"] = Image.open(io.BytesIO(archive.read(item))).convert("RGBA")
    for name in SETS:
        for side in (0, 1):
            for code, piece in CODES.items():
                png = cairosvg.svg2png(url=str(ROOT / name / f"{side}{code}.svg"), output_height=TALL)
                found[f"{name}/{side}/{piece}"] = Image.open(io.BytesIO(png)).convert("RGBA")
    return found


@lru_cache(maxsize=1)
def sprites():
    """{set: {(piece, side): RGBA image}}."""
    sets = {}
    with np.load(ROOT / "sprites.npz") as stored:
        for key in stored.files:
            name, side, piece = key.split("/")
            sets.setdefault(name, {})[piece, int(side)] = Image.fromarray(stored[key])
    return sets


if __name__ == "__main__":
    images = {}
    for key, image in collect().items():
        images[key] = np.asarray(image.resize((round(image.width * TALL / image.height), TALL), Image.Resampling.LANCZOS))
    counts = {name: sum(k.startswith(name + "/") for k in images) for name in ZIPS + SETS}
    assert set(counts.values()) == {len(NAMES) * 2}, counts
    np.savez_compressed(ROOT / "sprites.npz", **images)
    print(len(images), "images")
