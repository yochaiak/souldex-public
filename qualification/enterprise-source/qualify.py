"""Reproduce the public SOULDEX Enterprise 0.23.0 integrity gateway on a fresh receiver."""
import argparse
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import stat
import subprocess
import sys
import tomllib
from urllib.request import Request, urlopen
from zipfile import ZipFile

BASE_URL = "https://github.com/yochaiak/souldex-public/releases/download/enterprise-v0.23.0/"
RELEASE_SOURCE = "aa9348e02d709f5d77787790586f88ea5f3a4749"
ASSETS = {
    "source": ("SOULDEX-Enterprise-0.23.0-source.zip",
               "56a04ea99db8aa9011ad3291bdc06a62066fca4b7614ff152a43afd79320e00b", 3710458),
    "offer": ("SOULDEX-Enterprise-0.23.0-gateway-source.zip",
              "a1d34128d2d1960e5ed8618a7025d793ba0069c28b1590182ec40e84934c9047", 945674),
    "checksums": ("SOULDEX-Enterprise-0.23.0-SHA256SUMS.txt",
                  "3390aac22e94467e6edbded509917f476980e44f0c24dafadbea279ab2e37a44", 214),
}
PREFIX = "souldex-enterprise/"
MAC_SANDBOX = "/usr/bin/sandbox-exec"
MAC_OFFLINE = "(version 1)(allow default)(deny network*)"
MAC_LOOPBACK = (MAC_OFFLINE + '(allow network-bind network-inbound (local ip "localhost:*"))' +
                '(allow network-outbound (remote ip "localhost:*"))')
OFFLINE = "offline"
LOOPBACK = "loopback"
VERSION = "1.97.1"


@dataclass(frozen=True)
class ReleaseInputs:
    edition: str
    source_commit: str
    base_url: str
    assets: dict
    outer_files: int = 199
    kit_files: int = 192
    offer_members: int = 171
    asset_dir: Path | None = None


PUBLISHED = ReleaseInputs("0.23.0", RELEASE_SOURCE, BASE_URL, ASSETS)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def digest(path):
    with path.open("rb") as stream:
        from hashlib import file_digest
        return file_digest(stream, "sha256").hexdigest()


def candidate_inputs(path, asset_dir):
    record = json.loads(path.read_bytes())
    require(record.keys() == {"edition", "source_commit", "assets", "outer_files", "kit_files", "offer_members"},
            "candidate manifest fields differ")
    edition = record["edition"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", edition) is not None, "invalid candidate edition")
    require(re.fullmatch(r"[a-f0-9]{40}", record["source_commit"]) is not None, "candidate commit must be exact")
    suffixes = {"source": "source.zip", "offer": "gateway-source.zip", "checksums": "SHA256SUMS.txt"}
    require(record["assets"].keys() == suffixes.keys(), "candidate receipt needs all three assets")
    assets = {}
    for role, suffix in suffixes.items():
        pin = record["assets"][role]
        require(pin.keys() == {"sha256", "bytes"} and re.fullmatch(r"[a-f0-9]{64}", pin["sha256"])
                and type(pin["bytes"]) is int and pin["bytes"] > 0, "invalid candidate asset pin")
        assets[role] = (f"SOULDEX-Enterprise-{edition}-{suffix}", pin["sha256"], pin["bytes"])
    for field in ("outer_files", "kit_files", "offer_members"):
        require(type(record[field]) is int and record[field] > 0, "invalid candidate inventory size")
    return ReleaseInputs(edition, record["source_commit"], "", assets, record["outer_files"],
                         record["kit_files"], record["offer_members"], asset_dir.resolve(strict=True))


def download(directory, inputs):
    paths = {}
    for role, (name, expected, size) in inputs.assets.items():
        if inputs.asset_dir is not None:
            candidate = inputs.asset_dir / name
            require(candidate.is_file() and not candidate.is_symlink(), f"missing regular candidate asset: {name}")
            with candidate.open("rb") as stream:
                raw = stream.read(size + 1)
        else:
            request = Request(inputs.base_url + name, headers={"User-Agent": "SOULDEX-source-receiver"})
            with urlopen(request, timeout=60) as response:
                raw = response.read(size + 1)
        require(len(raw) == size and sha256(raw).hexdigest() == expected, role + " bytes differ")
        path = directory / name
        path.write_bytes(raw)
        paths[role] = path
    sums = dict(line.split()[::-1] for line in paths["checksums"].read_text().splitlines())
    expected = {inputs.assets[role][0]: inputs.assets[role][1] for role in ("source", "offer")}
    require(sums == expected, "published checksum file doesn't describe the selected pair")
    return paths


def materialize(paths, root, inputs):
    with ZipFile(paths["source"]) as archive, ZipFile(paths["offer"]) as offer:
        entries = archive.infolist()
        names = archive.namelist()
        require(len(names) == len(set(names)) == inputs.outer_files, "outer source listing differs")
        for entry in entries:
            suffix = entry.filename.removeprefix(PREFIX)
            path = PurePosixPath(suffix)
            mode = stat.S_IFMT(entry.external_attr >> 16)
            require(entry.filename.startswith(PREFIX) and not path.is_absolute() and bool(path.parts)
                    and ".." not in path.parts and suffix == path.as_posix() and "\\" not in suffix
                    and not entry.is_dir() and mode in (0, stat.S_IFREG), "unsafe reviewed archive entry")
            destination = root.joinpath(*path.parts)
            destination.parent.mkdir(exist_ok=True, parents=True)
            with destination.open("xb") as stream:
                stream.write(archive.read(entry))
        manifest = (root / "releases/enterprise-files.txt").read_text().splitlines()
        require(offer.namelist() == manifest == sorted(set(manifest)) and len(manifest) == inputs.offer_members,
                "corresponding source inventory differs")
        require(all(offer.read(name) == (root / name).read_bytes() for name in manifest),
                "corresponding source bytes differ from the reviewed outer archive")
    return dict(outer_files=len(names), source_offer_members=len(manifest))


def tool_env(work):
    home = work / "home"
    temp = work / "tmp"
    home.mkdir()
    temp.mkdir()
    return {
        "PATH": os.environ["PATH"],
        "HOME": str(home),
        "CFFIXED_USER_HOME": str(home),
        "TMPDIR": str(temp) + "/",
        "CARGO_HOME": str(home / "cargo"),
        "CARGO_TARGET_DIR": str(work / "target"),
        "CARGO_PROFILE_DEV_DEBUG": "0",
        "CARGO_PROFILE_DEV_STRIP": "symbols",
        "CARGO_INCREMENTAL": "0",
        "CARGO_TERM_COLOR": "never",
        "RUSTFLAGS": f"--remap-path-prefix={work}=/build",
        "RUSTUP_HOME": os.environ["RUSTUP_HOME"],
        "RUSTUP_TOOLCHAIN": VERSION,
        "LC_ALL": "en_US.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
    }


def isolated_command(command, env, profile):
    if profile is None:
        return command
    if sys.platform == "darwin":
        mac_profile = {OFFLINE: MAC_OFFLINE, LOOPBACK: MAC_LOOPBACK}[profile]
        return [MAC_SANDBOX, "-p", mac_profile, *command]
    # The root launcher only creates the network namespace and configures
    # loopback. It drops all privileges before launching the receiver.
    launcher = Path(__file__).with_name("linux-netns.sh").resolve(strict=True)
    if profile == OFFLINE:
        socket_filter = launcher.with_name("linux_no_inet.py")
        command = [sys.executable, "-IBS", socket_filter, *command]
    environment = [f"{key}={value}" for key, value in env.items()]
    return ["/usr/bin/sudo", "-n", "/usr/bin/unshare", "--net", "/bin/sh", launcher, profile,
            str(os.getuid()), str(os.getgid()), *environment, *command]


def run(args, directory, env, *, profile=None, timeout=120, capture=True):
    command = isolated_command([str(arg) for arg in args], env, profile)
    completed = subprocess.run(command, cwd=directory, env=env, timeout=timeout, text=True,
                               stdout=subprocess.PIPE if capture else None, check=True)
    return completed.stdout


def cache_summary(lock, cargo_home):
    packages = [item for item in tomllib.loads(lock.read_text())["package"] if "source" in item]
    require(len(packages) == 229, "unexpected registry lock inventory")
    expected = {}
    for item in packages:
        require(item["source"] == "registry+https://github.com/rust-lang/crates.io-index",
                "unexpected registry source")
        expected[f'{item["name"]}-{item["version"]}.crate'] = item["checksum"]
    require(len(expected) == 229, "registry package identity collision")
    downloaded = {}
    for archive in cargo_home.glob("registry/cache/*/*.crate"):
        require(archive.is_file() and not archive.is_symlink() and archive.name not in downloaded,
                "unexpected registry cache file")
        downloaded[archive.name] = digest(archive)
    require(downloaded == expected, "downloaded registry archives differ from Cargo.lock")
    freeze = json.dumps(downloaded, sort_keys=True, separators=(",", ":")).encode()
    return dict(archives=len(downloaded), inventory_sha256=sha256(freeze).hexdigest())


def offline_control(directory, env):
    # Linux denies the socket itself. On macOS the profile denies bind.
    test = """import socket
try:
    with socket.socket() as peer:
        peer.bind(("127.0.0.1", 0))
except PermissionError:
    print("network operation refused")
else:
    raise SystemExit("network denial control did not refuse")
"""
    require(run([sys.executable, "-IBS", "-c", test], directory, env,
                profile=OFFLINE).strip() == "network operation refused", "network denial control absent")


def linux_network_control(directory, env, profile):
    test = r"""
import errno
import os
from pathlib import Path
import socket
import subprocess
import sys

profile = sys.argv[1]
assert os.geteuid() != 0, "receiver ran as root"
capabilities = dict(line.split(":", 1) for line in Path("/proc/self/status").read_text().splitlines()
                    if line.startswith(("CapEff:", "CapPrm:", "CapBnd:")))
assert all(int(capabilities[key], 16) == 0 for key in ("CapEff", "CapPrm", "CapBnd"))
assert [name for _, name in socket.if_nameindex()] == ["lo"], "unexpected network device"
assert subprocess.check_output(["/usr/sbin/ip", "route", "show", "default"]).strip() == b"", "unexpected receiver route"
if profile == "offline":
    for family in (socket.AF_INET, socket.AF_INET6):
        try:
            socket.socket(family).close()
        except PermissionError:
            pass
        else:
            raise AssertionError("internet socket creation escaped the offline profile")
else:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        with socket.create_connection(listener.getsockname(), timeout=1):
            listener.accept()[0].close()
    try:
        socket.create_connection(("192.0.2.1", 443), timeout=1).close()
    except OSError as error:
        assert error.errno in {errno.ENETUNREACH, errno.EHOSTUNREACH}, error
    else:
        raise AssertionError("unexpected external network access")
print("namespace and capabilities verified")
"""
    require(run([sys.executable, "-IBS", "-c", test, profile], directory, env,
                profile=profile).strip() == "namespace and capabilities verified",
            f"Linux {profile} network namespace control failed")


def linux_host_details(work, source, env):
    os_version = platform.freedesktop_os_release()
    require(os_version["ID"] == "ubuntu" and os_version["VERSION_ID"] == "24.04",
            "Ubuntu 24.04 receiver required")
    tools = {}
    for key, args in {
        "cc": ["/usr/bin/cc", "--version"],
        "ld": ["/usr/bin/ld", "--version"],
        "libc": ["/usr/bin/ldd", "--version"],
        "openssl": ["/usr/bin/openssl", "version"],
    }.items():
        tools[key] = run(args, source, env).splitlines()[0]
    memory = next(line for line in Path("/proc/meminfo").read_text().splitlines()
                  if line.startswith("MemTotal:")).split()[1]
    return {
        "operating_system": os_version["PRETTY_NAME"],
        "kernel": platform.release(),
        "linux_tools": tools,
        "hosted_image_version": os.environ.get("ImageVersion"),
        "receiver_memory_kib": int(memory),
        "receiver_free_bytes": shutil.disk_usage(work).free,
    }


def check_jsonl(source, binary, env):
    # Keep raw fixture outcomes in memory. The receipt carries counts and assertions only.
    raw = run([sys.executable, "-B", "-E", "-s", "crates/enterprise/tests/jsonl_schema_comparison_http.py",
               "--binary", binary], source, env, profile=LOOPBACK)
    prefix = "JSONL_SCHEMA_COMPARISON_EVIDENCE="
    lines = [line.removeprefix(prefix) for line in raw.splitlines() if line.startswith(prefix)]
    require(len(lines) == 1, "missing published JSONL fixture receipt")
    evidence = json.loads(lines[0])
    forward, reverse = evidence["forward"], evidence["reverse"]
    require(forward["baseline"] == reverse["comparison"] and forward["comparison"] == reverse["baseline"],
            "JSONL reverse request changed either source result")
    expected_rows = (3, 4)
    expected_fields = {
        ("a.b",): ((2, 1), (3, 1)),
        ("a", "b"): ((2, 1), (2, 2)),
        ("old_only",): ((2, 1), (0, 4)),
        ("new_only",): ((0, 3), (3, 1)),
    }
    for side, label in enumerate(("baseline", "comparison")):
        data = forward[label]["result"]
        require(data["rows"] == expected_rows[side] and data["blank_lines"] == 1 and data["complete"] is True,
                "published JSONL records or coverage differ")
        fields = {tuple(field["path"]): (field["present"], field["missing"]) for field in data["fields"]}
        require(all(fields.get(path, (0, data["rows"])) == counts[side]
                    for path, counts in expected_fields.items()), "published JSONL field oracle differs")
    refusals = set(evidence["refusal_cases"])
    authorization_controls = {"missing-authentication", "peer-with-both-source-grants", "cross-workspace",
                              "cross-tenant", "first-source-not-granted", "second-source-not-granted",
                              "baseline-source-revoked", "comparison-source-revoked", "stale-policy-receipt"}
    capabilities = ("authorization", "restart", "revocation", "no_worker_runtime", "no_private_values",
                    "no_new_analytical_jobs_or_receipts")
    require(len(refusals) == len(evidence["refusal_cases"]) == 24 and authorization_controls <= refusals
            and all(evidence[name] is True for name in capabilities), "JSONL no-worker authorization evidence differs")
    return dict(source_rows=list(expected_rows), oracle_paths=len(expected_fields), fixture_refusals=len(refusals),
                authorization_controls=len(authorization_controls), restart_checked=True, revocation_checked=True,
                no_new_analytical_jobs_or_receipts=True, no_worker_runtime=True)


def execute(work, inputs):
    paths = download(work, inputs)
    source = work / "source"
    source.mkdir()
    sources = materialize(paths, source, inputs)
    env = tool_env(work)
    linux = sys.platform == "linux"
    host_details = linux_host_details(work, source, env) if linux else {"macos": platform.mac_ver()[0]}
    if linux:
        linux_network_control(source, env, OFFLINE)
        linux_network_control(source, env, LOOPBACK)
    cargo = shutil.which("cargo", path=env["PATH"])
    rustc = shutil.which("rustc", path=env["PATH"])
    openssl = shutil.which("openssl", path=env["PATH"])
    require(all((cargo, rustc, openssl)), "required clean host tool unavailable")
    toolchain = {name: run([path, "--version"], source, env).strip()
                 for name, path in (("rustc", rustc), ("cargo", cargo))}
    require(all(output.split()[1] == VERSION for output in toolchain.values()), "unpinned Rust toolchain")
    checked = run([sys.executable, "-IBS", "verify-kit.py"], source, env, profile=OFFLINE)
    require(f"Matched {inputs.kit_files} listed files." in checked, "embedded inventory qualification failed")
    lock = source / "Cargo.lock"
    lock_before = digest(lock)
    print("Fetching the pinned Cargo registry archives in an empty cache.", flush=True)
    run([cargo, "fetch", "--locked"], source, env, timeout=450, capture=False)
    cache = cache_summary(lock, Path(env["CARGO_HOME"]))
    require(not Path(env["CARGO_TARGET_DIR"]).exists(), "build target contains prior artifacts")
    offline_env = {**env, "CARGO_NET_OFFLINE": "true"}
    offline_control(source, offline_env)
    print("Building the gateway with locked inputs and process-level network denial.", flush=True)
    run([cargo, "build", "--offline", "--locked", "-j", "1", "-p", "souldex-enterprise"],
        source, offline_env, profile=OFFLINE, timeout=1200, capture=False)
    require(digest(lock) == lock_before and cache_summary(lock, Path(env["CARGO_HOME"])) == cache,
            "lock or fetched archives changed during offline build")
    binary = Path(env["CARGO_TARGET_DIR"]) / "debug/souldex-enterprise"
    require(binary.is_file() and not binary.is_symlink(), "missing built gateway")

    executable_edition = run([binary, "--version"], source, offline_env, profile=OFFLINE).strip()
    require(executable_edition == inputs.edition, "gateway version differs from the verified inputs")
    print("Checking the real loopback source offer and published integrity pilot.", flush=True)
    offer = run([sys.executable, "-IBS", "crates/enterprise/tests/source_offer.py", binary,
                 "--expected-archive", paths["offer"]], source, offline_env, profile=LOOPBACK)
    require(f"Unauthenticated loopback source offer matched {inputs.offer_members} source files." in offer,
            "actual source offer check failed")
    raw_report = work / "transient-integrity-pilot.json"
    run([sys.executable, "-IBS", "evaluation/enterprise/pilot.py", "--binary", binary,
         "--report", raw_report], source, offline_env, profile=LOOPBACK)
    result = json.loads(raw_report.read_bytes())
    wanted_permissions = dict(anonymous_audit=401, planner_audit=403, auditor_verify_source=403,
                              planner_verify_source=200, auditor_audit=200)
    require(result["mode"] == "source integrity only" and result["rows"] == 8
            and result["source_offer"] == dict(files=inputs.offer_members, sha256=inputs.assets["offer"][1])
            and result["permissions"] == wanted_permissions and result["restored_files"] > 0
            and result["audit_before_backup"]["denied"] >= 1, "published pilot receipt differs from contract")
    require(result["source_sha256"] == digest(source / "evaluation/enterprise/allocations.csv")
            and result["gateway_sha256"] == digest(binary), "pilot receipt not bound to received source and gateway")

    print("Checking the archived two-source JSONL authorization and field oracle.", flush=True)
    jsonl = check_jsonl(source, binary, offline_env)

    print("Verifying current-policy restart against an earlier stopped snapshot.", flush=True)
    restore = work / "restore_replay.py"
    shutil.copyfile(Path(__file__).with_name("restore_replay.py"), restore)
    guarded = json.loads(run([sys.executable, "-IBS", restore, source, binary], source,
                             offline_env, profile=LOOPBACK))
    require(guarded == {"current_restart": 200, "revoked_actor_after_restart": 403,
                        "old_policy_refused_before_listener": True, "stopped_inventory_preserved": True},
            "guarded restore acceptance receipt differs")
    platform_checks = {}
    if linux:
        print("Checking the Linux managed probes and configured startup refusal.", flush=True)
        managed_script = Path(__file__).with_name("linux_managed_refusal.py").resolve(strict=True)
        managed = json.loads(run([sys.executable, "-IBS", managed_script, source, binary],
                                 source, offline_env, profile=LOOPBACK))
        expected_refusals = {"app_probe_stage": "platform", "standalone_probe_stage": "platform",
                             "app_refused_before_listener": True, "standalone_refused_before_listener": True,
                             "stopped_inventory_preserved": True}
        require(managed == expected_refusals, "Linux managed-runtime receipt differs")
        platform_checks = {"linux_managed_refusal": managed,
                           "linux_loopback_only_control": True, "linux_unprivileged_receiver": True,
                           "linux_offline_inet_sockets_denied": True}
    return dict(edition=inputs.edition, release_source_commit=inputs.source_commit,
                archive_sha256=inputs.assets["source"][1], offer_sha256=inputs.assets["offer"][1],
                checksums_file_sha256=inputs.assets["checksums"][1],
                platform=platform.system(), architecture=platform.machine(), **host_details,
                python=platform.python_version(), toolchain=toolchain,
                source={**sources, "kit_verified_files": inputs.kit_files, "cargo_lock_sha256": lock_before},
                registry_cache=cache, gateway_sha256=digest(binary),
                build={"offline_locked": True, "process_network_denial_control": True,
                       "target_had_prior_artifacts": False},
                integrity={"rows": 8, "permissions": wanted_permissions,
                           "source_members_served_unauthenticated": inputs.offer_members,
                           "cold_copy_files": result["restored_files"],
                           "audit_continuity_checked": True},
                jsonl=jsonl, guarded_restore=guarded, managed_worker_exercised=False,
                whole_host_offline=False, **platform_checks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--candidate-manifest", type=Path,
                        help="verify assets staged from the exact public candidate commit")
    parser.add_argument("--asset-dir", type=Path, help="staged package generated at the candidate commit")
    args = parser.parse_args()
    require((sys.platform, platform.machine()) in {("darwin", "arm64"), ("linux", "x86_64")}
            and os.getuid() != 0, "unprivileged Apple silicon macOS or x86_64 Linux receiver required")
    work = args.scratch.resolve(strict=True)
    report = args.report.absolute()
    require(work.is_dir() and not args.scratch.is_symlink() and not any(work.iterdir())
            and work.stat().st_uid == os.geteuid() and not stat.S_IMODE(work.stat().st_mode) & 0o077
            and not report.exists(), "use a new empty owner-only scratch directory and new receipt path")
    os.umask(0o077)
    require(bool(args.candidate_manifest) == bool(args.asset_dir),
            "candidate manifest and prepared asset directory must be provided together")
    inputs = candidate_inputs(args.candidate_manifest, args.asset_dir) if args.candidate_manifest else PUBLISHED
    receipt = execute(work, inputs)
    with report.open("x", encoding="utf-8") as output:
        json.dump(receipt, output, sort_keys=True, indent=2)
        output.write("\n")


if __name__ == "__main__":
    main()
