"""Build the public Enterprise source package and corresponding source from a Git commit."""
import argparse
import ast
from hashlib import file_digest
import json
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

REPOSITORY = Path(__file__).resolve().parents[2]


def sha256(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def extract_commit(commit, source, archive):
    with archive.open("wb") as stream:
        subprocess.run(["git", "archive", "--format=tar", f"{commit}:enterprise"],
                       cwd=REPOSITORY, stdout=stream, check=True)
    files = {}
    source.mkdir()
    with tarfile.open(archive, "r:") as snapshot:
        for member in snapshot:
            if member.isdir():
                continue
            name = PurePosixPath(member.name)
            if (not member.isfile() or name.is_absolute() or ".." in name.parts
                    or name.as_posix() != member.name or member.name in files):
                raise ValueError(f"Unexpected source entry {member.name}")
            destination = source.joinpath(*name.parts)
            destination.parent.mkdir(parents=True, exist_ok=True)
            with snapshot.extractfile(member) as incoming, destination.open("xb") as file:
                shutil.copyfileobj(incoming, file)
            mode = stat.S_IFREG | (0o755 if member.mode & 0o111 else 0o644)
            destination.chmod(mode & 0o777)
            files[member.name] = mode
    return files


def make_packages(source, files, output, commit):
    verifier = [sys.executable, "-IBS", "verify-kit.py"]
    subprocess.run(verifier, cwd=source, check=True)
    manifest = source / "crates/enterprise/Cargo.toml"
    version = tomllib.loads(manifest.read_text())["package"]["version"]
    preflight = ast.parse((source / "tools/restore_preflight.py").read_text())
    adapter_versions = [
        ast.literal_eval(statement.value)
        for statement in preflight.body if isinstance(statement, ast.Assign)
        and any(isinstance(target, ast.Name) and target.id == "GATEWAY_VERSION" for target in statement.targets)
    ]
    if adapter_versions != [version]:
        raise ValueError("The guarded restore adapter must review this gateway version before packaging")
    stem = f"SOULDEX-Enterprise-{version}"
    outer = output / (stem + "-source.zip")
    offer = output / (stem + "-gateway-source.zip")
    sums = output / (stem + "-SHA256SUMS.txt")
    with ZipFile(outer, "x", compression=ZIP_DEFLATED) as zip_file:
        for name, mode in sorted(files.items()):
            info = ZipInfo(f"souldex-enterprise/{name}", (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = mode << 16
            zip_file.writestr(info, (source / name).read_bytes(), compress_type=ZIP_DEFLATED)
    subprocess.run([sys.executable, "-IBS", "tools/source_offer.py", offer], cwd=source, check=True)
    sums.write_text("".join(f"{sha256(asset)}  {asset.name}\n" for asset in (outer, offer)))

    with ZipFile(offer) as zip_file:
        names = (source / "releases/enterprise-files.txt").read_text().splitlines()
        if zip_file.namelist() != names or any(zip_file.read(n) != (source / n).read_bytes() for n in names):
            raise ValueError("Gateway source does not match the public archive")

    record = {
        "edition": version,
        "release_source_commit": commit,
        "source_inventory": {
            "outer_files": len(files),
            "declared_files": len((source / "FILES.sha256").read_text().splitlines()),
            "gateway_offer_files": len(names),
        },
        "assets": {
            role: {"name": asset.name, "sha256": sha256(asset), "bytes": asset.stat().st_size}
            for role, asset in (("source", outer), ("offer", offer), ("checksums", sums))
        },
    }
    (output / "release-inputs.json").write_text(json.dumps(record, indent=2, sort_keys=True) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ref", required=True, help="Public Git ref or exact source commit")
    parser.add_argument("--output", required=True, type=Path, help="New output directory")
    args = parser.parse_args()
    commit = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", f"{args.ref}^{{commit}}"],
        cwd=REPOSITORY, text=True,
    ).strip()
    output = args.output.resolve()
    with tempfile.TemporaryDirectory(prefix="enterprise-source-") as temp:
        work = Path(temp)
        files = extract_commit(commit, work / "source", work / "source.tar")
        output.mkdir(mode=0o700)
        make_packages(work / "source", files, output, commit)
    print(output / "release-inputs.json")


if __name__ == "__main__":
    main()
