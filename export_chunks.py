#!/usr/bin/env python3
"""Convert a Minecraft chunk-logger .dat NBT file to JSON for the web app."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import nbtlib

METRIC_KEYS = ("multAdd", "multRem", "multMul", "multDiv", "multSub")


def export(dat_path: Path, out_path: Path) -> int:
    nbt = nbtlib.load(dat_path)
    if "data" not in nbt or "chunks" not in nbt["data"]:
        raise ValueError(f"{dat_path} missing data.chunks")

    chunks = []
    for c in nbt["data"]["chunks"]:
        row = {
            "chunk_x": int(c["chunk_x"]),
            "chunk_z": int(c["chunk_z"]),
        }
        for key in METRIC_KEYS:
            row[key] = float(c[key])
        chunks.append(row)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps({"chunks": chunks}, separators=(",", ":")))
    print(f"Wrote {len(chunks)} chunks to {out_path}")
    return len(chunks)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dat_file", type=Path)
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=Path("web/chunks.json"),
        help="Output JSON path (default: web/chunks.json)",
    )
    args = parser.parse_args(argv)
    if not args.dat_file.is_file():
        print(f"File not found: {args.dat_file}", file=sys.stderr)
        return 1
    export(args.dat_file, args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
