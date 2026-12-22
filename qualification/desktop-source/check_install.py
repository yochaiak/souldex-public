"""Check a completed source-kit install in a disposable GitHub macOS home."""

import argparse
import contextlib
from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import sqlite3
import stat
import subprocess
import sys
import tempfile
from xml.etree import ElementTree
from zipfile import ZipFile


VERSION = "0.73.0"
LAYOUT = "SOULDEX-local-installer-1"
FIXTURE_ID = "bc" * 16
FIXTURE_TITLE = "Synthetic SOULDEX release qualification"
FIXTURE_MESSAGE = "Synthetic notebook counts are three and two."
IDENTIFIER = re.compile(r"[a-f0-9]{32}")
SHA256 = re.compile(r"[a-f0-9]{64}")
XLSX_NS = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def require(condition, failure):
    if not condition:
        raise ValueError(failure)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def private_directory(path):
    mode = path.lstat()
    require(
        path.resolve(strict=True) == path
        and stat.S_ISDIR(mode.st_mode)
        and mode.st_uid == os.getuid()
        and stat.S_IMODE(mode.st_mode) & 0o077 == 0,
        "Expected an owned private ordinary directory.",
    )
    return path


def ordinary_file(path):
    mode = path.lstat()
    require(
        path.resolve(strict=True) == path
        and stat.S_ISREG(mode.st_mode)
        and mode.st_uid == os.getuid()
        and mode.st_nlink == 1
        and stat.S_IMODE(mode.st_mode) & 0o022 == 0,
        "Expected an owned ordinary file without links.",
    )
    return path


def new_runner_home():
    require(os.environ.get("GITHUB_ACTIONS") == "true", "Run this check in GitHub Actions.")
    host = os.uname()
    require(host.sysname == "Darwin" and host.machine == "arm64", "Expected an Apple-silicon Mac.")
    runner_temp_value = os.environ.get("RUNNER_TEMP")
    home_value = os.environ.get("HOME")
    require(runner_temp_value and home_value, "Expected runner-owned temporary paths.")
    runner_temp = Path(runner_temp_value).resolve(strict=True)
    home = private_directory(Path(home_value))
    require(home != runner_temp and home.is_relative_to(runner_temp), "Home is outside the runner scratch area.")
    require(os.environ.get("CFFIXED_USER_HOME") == str(home), "CFFIXED_USER_HOME differs from the qualification home.")
    return home


class Installation:
    def __init__(self, kit, home):
        require(kit.is_absolute() and kit.is_dir() and kit.resolve(strict=True) == kit,
                "Choose the absolute candidate kit directory without links.")
        self.kit = kit
        self.launcher = ordinary_file(kit / "SOULDEX.command")
        self.base = private_directory(home / "SOULDEX Local")

    def command(self, action, *arguments, timeout=150):
        result = subprocess.run(
            [str(self.launcher), action, *map(str, arguments)],
            cwd=self.kit, stdin=subprocess.DEVNULL, text=True,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout,
        )
        require(result.returncode == 0, f"Source kit {action} failed with exit {result.returncode}.")
        return result.stdout

    def state(self):
        state = json.loads(ordinary_file(self.base / "installation.json").read_bytes())
        require(state.get("layout") == LAYOUT, "Managed installation layout differs.")
        require(state.get("active"), "No active installation.")
        self.checked_selection(state["active"])
        if state.get("previous"):
            self.checked_selection(state["previous"])
        return state

    def checked_selection(self, selection):
        for field in ("release", "profile"):
            require(IDENTIFIER.fullmatch(selection[field]), "Invalid release or profile selection.")
        require(selection["version"] == VERSION, "Unexpected SOULDEX version.")
        require(SHA256.fullmatch(selection["manifest"]), "Invalid installed manifest digest.")
        if "namespace" in selection:
            require(IDENTIFIER.fullmatch(selection["namespace"]), "Invalid journal namespace.")
        profile = private_directory(self.base / "profiles" / selection["profile"])
        release = private_directory(self.base / "releases" / selection["release"])
        require(digest(ordinary_file(release / "manifest.json")) == selection["manifest"],
                "Installed manifest changed.")
        return profile, release

    def journal(self, selection):
        profile, _ = self.checked_selection(selection)
        require("namespace" in selection, "Expected an imported journal selection.")
        root = private_directory(profile / ".souldex")
        namespace = private_directory(root / ("Studio-" + selection["namespace"]))
        return ordinary_file(namespace / "conversations.sqlite")


def make_fixture(path):
    with contextlib.closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE conversations(id TEXT, data TEXT)")
        fixture = {
            "id": FIXTURE_ID, "title": FIXTURE_TITLE,
            "messages": [{"role": "user", "content": FIXTURE_MESSAGE}],
        }
        db.execute("INSERT INTO conversations VALUES (?, ?)", (FIXTURE_ID, json.dumps(fixture)))
        db.commit()
    path.chmod(0o600)
    return digest(ordinary_file(path))


def verify_journal(path):
    require(not any(os.path.lexists(str(path) + suffix) for suffix in ("-wal", "-shm", "-journal")),
            "Expected a closed synthetic journal.")
    with contextlib.closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        require(db.execute("PRAGMA quick_check").fetchall() == [("ok",)], "Journal integrity check failed.")
        rows = db.execute("SELECT id, rev, data FROM conversations ORDER BY id").fetchall()
    require(len(rows) == 1 and rows[0][:2] == (FIXTURE_ID, 1), "Reopened journal has the wrong fixture rows.")
    record = json.loads(rows[0][2])
    require(record["id"] == FIXTURE_ID and record["title"] == FIXTURE_TITLE
            and record["policy"] == "off" and record["versions"] == [], "Migrated conversation metadata changed.")
    messages = record["messages"]
    require(len(messages) == 1 and messages[0]["role"] == "user"
            and messages[0]["content"] == FIXTURE_MESSAGE and messages[0]["localOnly"] is True,
            "Migrated conversation text changed.")
    return digest(path)


def workbook_evidence(path):
    with ZipFile(ordinary_file(path)) as workbook:
        sheet_part = "xl/worksheets/sheet1.xml"
        require(workbook.getinfo(sheet_part).file_size < 65536, "Unexpected invoice worksheet size.")
        sheet = ElementTree.fromstring(workbook.read(sheet_part))
        strings = []
        if "xl/sharedStrings.xml" in workbook.namelist():
            require(workbook.getinfo("xl/sharedStrings.xml").file_size < 65536,
                    "Unexpected invoice string table size.")
            table = ElementTree.fromstring(workbook.read("xl/sharedStrings.xml"))
            strings = ["".join(item.itertext()) for item in table.findall("x:si", XLSX_NS)]
    cells = {cell.attrib["r"]: cell for cell in sheet.findall(".//x:c", XLSX_NS)}

    def content(address):
        cell = cells[address]
        value = cell.findtext("x:v", namespaces=XLSX_NS)
        if cell.get("t") == "s":
            return strings[int(value)]
        if cell.get("t") == "inlineStr":
            return "".join(cell.find("x:is", XLSX_NS).itertext())
        return value

    expected_rows = (
        ("A101", "1000", "1000", "0"),
        ("A102", "2000", "1975", "25"),
        ("A103", "2000", "2000", "0"),
    )
    observed = tuple(tuple(content(column + str(row)) for column in "ABCD") for row in range(4, 7))
    require(observed == expected_rows, "Invoice workbook rows changed.")
    for row, column, total in ((10, "B", "5000"), (11, "C", "4975"), (12, "D", "25")):
        address = "B" + str(row)
        require(cells[address].findtext("x:f", namespaces=XLSX_NS) == f"SUM({column}4:{column}6)"
                and Decimal(content(address)) == Decimal(total), "Invoice workbook summary or formula changed.")
    return {"sha256": digest(path), "invoice": "A102", "outstanding_usd_cents": 25, "verified_rows": 3}


def qualify(kit):
    home = new_runner_home()
    installed = Installation(kit, home)
    initial = installed.state()
    original = initial["active"]
    require(initial["previous"] is None and "namespace" not in original,
            "Expected the first setup selection without an existing journal import.")
    profile, release = installed.checked_selection(original)
    ordinary_studio = profile / ".souldex" / "Studio"
    ordinary_workbench = profile / ".souldex" / "Workbench"
    require(not os.path.lexists(ordinary_studio) and not os.path.lexists(ordinary_workbench),
            "Ordinary profile is not fresh.")
    app = release / "SOULDEX.app"
    info = plistlib.loads(ordinary_file(app / "Contents" / "Info.plist").read_bytes())
    require(info["CFBundleIdentifier"] == "ai.souldex.workspace.local"
            and info["CFBundleShortVersionString"] == info["CFBundleVersion"] == VERSION,
            "Bundle identity or version differs.")
    verified = installed.command("verify")
    require(f"First launch passed · Desktop and Workbench {VERSION} · renderer ready · zero jobs" in verified,
            "Missing real packaged renderer and Workbench startup receipt.")
    models = installed.command("models-check")
    require(re.search(r"Model discovery · [1-9]\d* pack descriptions · no weights · missing model rejected", models),
            "Expected an empty reviewed model catalog probe.")

    with tempfile.TemporaryDirectory(dir=home, prefix="synthetic-qualification-") as temp:
        scratch = Path(temp)
        workbook = scratch / "reconciliation.xlsx"
        result = installed.command("example", workbook)
        require("A102 +25¢" in result and "Verified sample workbook" in result,
                "Missing native invoice workbook receipt.")
        invoice = workbook_evidence(workbook)
        fixture = scratch / "conversations.sqlite"
        fixture_hash = make_fixture(fixture)
        require("1 conversations imported" in installed.command("import", fixture),
                "Expected one imported synthetic conversation.")
        named = installed.state()
        require(named["previous"] == original and named["active"].get("namespace") is not None
                and {key: value for key, value in named["active"].items() if key != "namespace"} == original,
                "Import did not retain the original application and profile.")
        journal = verify_journal(installed.journal(named["active"]))
        snapshot = re.search(r"^Snapshot ([a-f0-9]{32})\b", installed.command("backup"), re.MULTILINE)
        require(snapshot, "The backup did not return a synthetic snapshot identifier.")
        snapshot_id = snapshot.group(1)
        snapshot_root = private_directory(installed.base / "backups" / snapshot_id)
        data = private_directory(snapshot_root / "data")
        backup_journal = ordinary_file(data / ("Studio-" + named["active"]["namespace"]) / "conversations.sqlite")
        require(verify_journal(backup_journal) == journal, "Backup journal bytes differ.")
        installed.command("restore", snapshot_id)
        restored = installed.state()
        require(restored["previous"] == named["active"]
                and restored["active"]["profile"] != original["profile"]
                and {key: value for key, value in restored["active"].items() if key != "profile"}
                == {key: value for key, value in named["active"].items() if key != "profile"},
                "Restore did not select a distinct profile with the same application and namespace.")
        require(verify_journal(installed.journal(restored["active"])) == journal,
                "Restored journal bytes differ.")
        installed.command("rollback")
        rolled = installed.state()
        require(rolled["active"] == named["active"] and rolled["previous"] == restored["active"],
                "Rollback did not reselect the exact pre-restore application, profile and namespace.")
        require(verify_journal(installed.journal(rolled["active"])) == journal
                and verify_journal(installed.journal(rolled["previous"])) == journal,
                "Rollback changed the selected or restored journal.")
        require(digest(fixture) == fixture_hash, "The original synthetic input changed.")

    require(not os.path.lexists(ordinary_studio) and not os.path.lexists(ordinary_workbench)
            and installed.checked_selection(original) == (profile, release),
            "The first ordinary application or profile changed.")
    return {
        "version": VERSION,
        "host_architecture": "arm64",
        "installed_bundle_identifier": info["CFBundleIdentifier"],
        "installed_manifest_sha256": original["manifest"],
        "installed_desktop_sha256": digest(ordinary_file(app / "Contents" / "MacOS" / "SOULDEX")),
        "installed_workbench_sha256": digest(ordinary_file(app / "Contents" / "MacOS" / "souldex-workbench")),
        "local_bundle_seal_verified": True,
        "packaged_renderer_ready": True,
        "paired_workbench_version_verified": True,
        "scheduled_jobs": 0,
        "model_probe": "no weights in isolated inventory; missing model refused",
        "invoice_workbook": invoice,
        "synthetic_closed_journal": "one conversation independently reopened and matched before and after rollback",
        "same_version_restore": "byte-identical journal restored into a distinct managed profile",
        "same_version_rollback": "exact pre-restore application, profile and namespace reselected",
        "original_ordinary_selection_preserved": True,
        "older_version_upgrade_tested": False,
        "developer_id_notarization_tested": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kit", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        receipt = qualify(args.kit)
    except Exception as error:
        # Avoid emitting a runner pathname or application log into a public artifact.
        reason = str(error) if type(error) is ValueError and "\n" not in str(error) else type(error).__name__
        print(f"Desktop source installation qualification stopped: {reason}", file=sys.stderr)
        return 1
    print(json.dumps(receipt, sort_keys=True, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
