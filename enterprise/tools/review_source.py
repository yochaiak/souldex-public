"""Read-only comparison with the Enterprise 0.24.0 source edition."""
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright Yochai Akoka
import argparse
import csv
from hashlib import sha256
from io import StringIO
from pathlib import Path
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED, ZIP_STORED
from zlib import error as CompressionError

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "FILES.sha256"
PIN = "278b0d152dc6007882eae1c5695bdda18787253761d9fc9245bad60a6b4aafae"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def read_original(name, expected):
    path = ROOT / name
    require(path.is_relative_to(ROOT) and path.resolve() == path and path.is_file(),
            "Expected a regular source file at " + name)
    raw = path.read_bytes()
    require(sha256(raw).hexdigest() == expected, "Source edition mismatch at " + name)
    return raw


def originals():
    manifest = read_original(MANIFEST, PIN)
    files = {}
    for row in manifest.decode("utf-8").splitlines():
        expected, name = row.split("  ", 1)
        files[name] = read_original(name, expected)
    names = files["releases/enterprise-files.txt"].decode("utf-8").splitlines()
    require(len(files) == 192 and len(names) == 171 and names == sorted(set(names))
            and set(names) <= files.keys(), "Unexpected source inventory")
    return files, names


def compare(path, files, names):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= 8388608,
            "Supply a regular local source offer of at most 8 MiB.")
    with ZipFile(path) as archive:
        require(sorted(archive.namelist()) == names, "Source offer member list differs.")
        for info in archive.infolist():
            require(info.compress_type in (ZIP_DEFLATED, ZIP_STORED), "Unsupported ZIP compression.")
            raw = files[info.filename]
            require(info.file_size == len(raw), "Unexpected source member length.")
            require(archive.read(info) == raw, "Source offer content differs at " + info.filename)


def exercise(raw):
    # The complete CSV matched the fixed inventory above.
    rows = csv.DictReader(StringIO(raw.decode("utf-8"), newline=""))
    totals = {"2024": 0, "2025": 0}
    for line, row in enumerate(rows, 2):
        year = row["fiscal_year"]
        if row["currency"] != "ILS" or year not in totals:
            print(f"Line {line} excluded from 2024 and 2025 ILS totals.")
            continue
        totals[year] += int(row["net_amount"].replace(".", ""))
    require(totals == {"2024": 1600000, "2025": 1800000}, "Fixture total mismatch.")
    for year, amount in totals.items():
        units, cents = divmod(amount, 100)
        print(f"{year}   {units:,}.{cents:02d} ILS")
    units, cents = divmod(totals["2025"] - totals["2024"], 100)
    print(f"Change +{units:,}.{cents:02d} ILS")
    print("Fixture arithmetic only. No gateway, permission or recovery check.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--offer", type=Path, help="Optional local ZIP returned by GET /source")
    args = parser.parse_args()
    try:
        files, names = originals()
        print("193 original files verified, including 171 gateway source inputs.")
        if args.offer is not None:
            compare(args.offer, files, names)
            print("All 171 supplied ZIP members match the reviewed files.")
        exercise(files["evaluation/enterprise/allocations.csv"])
    except (OSError, ValueError, BadZipFile, RuntimeError, CompressionError, EOFError):
        raise SystemExit("Unable to read the reviewed source or offer.") from None


if __name__ == "__main__":
    main()
