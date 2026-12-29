"""Download the fonts and piece images for training, or verify the copies."""

from pathlib import Path
import argparse
import hashlib
import json
import subprocess
import time

SOURCES = json.loads(Path(__file__).with_name("sources.json").read_text())
ROOT = Path("data")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def restore(item, fetch):
    path = ROOT / item["path"]
    if not path.exists() and fetch:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(path.suffix + ".part")
        time.sleep(1)
        subprocess.run(
            [
                "curl",
                "--proto",
                "=https",
                "--max-time",
                "180",
                "-fsSL",
                item["url"],
                "-o",
                str(temp),
            ],
            check=True,
        )
        if digest(temp) != item["sha256"]:
            raise ValueError(f"Source changed: {path}")
        temp.replace(path)
    if digest(path) != item["sha256"]:
        raise ValueError(f"Modified file: {path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--fetch", action="store_true")
    args = parser.parse_args()
    for item in SOURCES:
        restore(item, args.fetch)
