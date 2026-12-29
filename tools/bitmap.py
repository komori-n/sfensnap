"""Characters drawn dot by dot, as Windows showed small text for decades.

Outline fonts scaled down without grey edges do not have these shapes.
Shinonome is in the public domain; M+ BITMAP FONTS may be used without limit.
"""

from functools import lru_cache
from pathlib import Path
import tarfile

from PIL import Image

ROOT = Path("data") / "fonts" / "bitmap"
# Family: size: files for full-width and half-width characters.
FAMILIES = {
    "dots:gothic": {12: ["shnmk12.bdf", "shnm6x12a.bdf"], 14: ["shnmk14.bdf", "shnm7x14a.bdf"], 16: ["shnmk16.bdf", "shnm8x16a.bdf"]},
    "dots:mincho": {12: ["shnmk12min.bdf", "shnm6x12a.bdf"], 14: ["shnmk14min.bdf", "shnm7x14a.bdf"], 16: ["shnmk16min.bdf", "shnm8x16a.bdf"]},
    "dots:bold": {12: ["shnmk12b.bdf", "shnm6x12ab.bdf"], 14: ["shnmk14b.bdf", "shnm7x14ab.bdf"], 16: ["shnmk16b.bdf", "shnm8x16ab.bdf"]},
    "dots:mplus": {10: ["mplus_j10r.bdf"], 12: ["mplus_j12r.bdf", "shnm6x12a.bdf"]},
}  # fmt: skip


@lru_cache(maxsize=None)
def files():
    """The text of every font file in use."""
    wanted = {name for sizes in FAMILIES.values() for names in sizes.values() for name in names}
    found = {}
    for path in sorted(ROOT.glob("*.tar.*")):
        with tarfile.open(path) as archive:
            for member in archive:
                name = member.name.rpartition("/")[2]
                if member.isfile() and name in wanted:
                    found[name] = archive.extractfile(member).read().decode("latin-1")
    return found


@lru_cache(maxsize=None)
def characters(family, size):
    """Character: (width, height, x, y, rows) in one size of a family."""
    table = {}
    for name in FAMILIES[family][size]:
        text = files()[name]
        wide = "JISX0208" in text[:3000].upper()
        for part in text.split("\nENCODING ")[1:]:
            code = int(part.split(None, 1)[0])
            try:
                char = bytes([0x1B, 0x24, 0x42, code >> 8, code & 255]).decode("iso2022_jp") if wide else chr(code)
            except UnicodeDecodeError:
                continue
            box = part.split("\nBBX ", 1)[1].split("\n", 1)[0].split()
            rows = part.split("\nBITMAP\n", 1)[1].split("\nENDCHAR", 1)[0].split()
            table[char] = (*map(int, box), rows)
    return table


def nearest(family, size):
    return min(FAMILIES[family], key=lambda k: abs(k - size))


def supports(family, char):
    return all(char in characters(family, size) for size in FAMILIES[family])


def draw(family, size, char):
    """A mask with the character cell in its centre."""
    w, h, dx, dy, rows = characters(family, size)[char]
    mask = Image.new("L", (size * 2 + 4, size * 2 + 4))
    if w and h:
        bits = Image.frombytes("1", (w, h), bytes.fromhex("".join(rows)))
        # Cells reach from two dots below the base line to the full size.
        advance = size if ord(char) > 255 else size // 2
        left, top = size + 2 - advance // 2 + dx, size + 2 + size // 2 - 2 - dy - h
        mask.paste(255, (left, top), bits)
    return mask
