"""Reproduce ordinary and named Desktop first use through actual macOS controls."""
import argparse
import contextlib
import csv
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time


KEY = "Discover how the two tables relate across all rows."
RECONCILE = ('Reconcile "InvoiceCents" with "PaidMinor" using the discovered key in USD minor units; '
             'currency fields "Currency" and "CCY".')
FIXTURE_ID = "316cb843d47c4754a8f731bb738e58e7"
SECOND_FIXTURE_ID = "9a0af71b5e6148c783316f3526389fbc"
TOOL = Path(__file__).with_name("desktop_ui.applescript")


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def progress(step):
    print("Native first-use phase " + step, file=sys.stderr, flush=True)


def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def wait_until(check, label, seconds=90):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(.35)
    raise RuntimeError("Timed out at " + label)


def action(pid, verb, value=None, strict=True):
    command = ["/usr/bin/osascript", str(TOOL), str(pid), verb]
    if verb == "choose-path":
        require(isinstance(value, str), "Expected a selected synthetic path.")
        selected = Path(value)
        require(str(selected.parent).isascii() and selected.name.isascii(),
                "This native fixture uses an ASCII folder and filename.")
        subprocess.run(["/usr/bin/pbcopy"], input=str(selected), text=True, check=True, timeout=5)
        command.append(str(selected))
    elif verb == "paste":
        require(isinstance(value, str), "Expected a synthetic question.")
        subprocess.run(["/usr/bin/pbcopy"], input=value, text=True, check=True, timeout=5)
    elif value is not None:
        command.append(value)
    r = subprocess.run(command, capture_output=True, text=True, timeout=15)
    if strict:
        require(r.returncode == 0, "macOS Accessibility action failed at " + verb + ": " + r.stderr.strip())
    return r.returncode == 0


def child_of(owner):
    result = subprocess.run(["/bin/ps", "-axwwo", "pid=,ppid=,comm="], check=True, capture_output=True, text=True)
    for row in result.stdout.splitlines():
        pid, ppid, filename = row.strip().split(None, 2)
        if int(ppid) == owner and filename.endswith("/Contents/MacOS/SOULDEX"):
            return int(pid)
    return None


def query(path, sql, args=()):
    if not path.is_file():
        return []
    try:
        with contextlib.closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=.25)) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            return db.execute(sql, args).fetchall()
    except sqlite3.OperationalError as error:
        if "no such table" in str(error) or "locked" in str(error):
            return []
        raise


def conversations(path):
    return {owner: json.loads(data) for owner, data in
            query(path, "SELECT id, data FROM conversations ORDER BY id")}


def grants(path):
    return query(path, "SELECT owner, path FROM data_grants ORDER BY owner, path")


class Managed:
    def __init__(self, kit, home):
        self.kit = kit
        self.launcher = kit / "SOULDEX.command"
        self.base = home / "SOULDEX Local"

    def command(self, verb, *args):
        proc = subprocess.run([self.launcher, verb, *args], cwd=self.kit,
                              stdin=subprocess.DEVNULL, text=True, capture_output=True, timeout=120)
        require(proc.returncode == 0, "Managed launcher refused " + verb + ": " + proc.stderr.strip())
        return proc.stdout

    def state(self):
        state = json.loads((self.base / "installation.json").read_bytes())["active"]
        for field in ("release", "profile"):
            require(re.fullmatch(r"[0-9a-f]{32}", state[field]), "Invalid active installation selection.")
        require(state["version"] == "0.73.0", "Expected the published 0.73.0 application.")
        return state

    def active_journal(self):
        state = self.state()
        namespace = state.get("namespace")
        if namespace is not None:
            require(re.fullmatch(r"[0-9a-f]{32}", namespace), "Unexpected namespace.")
        dirname = "Studio-" + namespace if namespace else "Studio"
        return self.base / "profiles" / state["profile"] / ".souldex" / dirname / "conversations.sqlite"

    @contextlib.contextmanager
    def opened(self):
        proc = subprocess.Popen([self.launcher, "open"], cwd=self.kit, start_new_session=True,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        native = None
        try:
            progress("wait for managed process")
            native = wait_until(lambda: child_of(proc.pid), "the managed native application PID", 40)
            wait_until(lambda: action(native, "window", strict=False), "the real accessible Desktop window", 40)
            progress("real Mac window ready")
            yield native
            action(native, "quit")
            require(proc.wait(timeout=35) == 0, "The application did not quit cleanly.")
        finally:
            if proc.poll() is None:
                # Only this run's managed launcher and its own process group.
                os.killpg(proc.pid, 15)
                proc.wait(timeout=10)


def wait_for_control(pid, verb, value, label, seconds):
    try:
        wait_until(lambda: action(pid, verb, value, strict=False), label, seconds)
    except (RuntimeError, subprocess.TimeoutExpired):
        try:
            details = subprocess.run(["/usr/bin/osascript", str(TOOL), str(pid), "inventory"],
                                     capture_output=True, text=True, timeout=16)
            print((details.stdout or details.stderr).strip()[:8000], file=sys.stderr)
        except subprocess.TimeoutExpired:
            print("The read-only AX inventory timed out.", file=sys.stderr)
        raise


def click(pid, title):
    wait_for_control(pid, "press", title, "the " + title + " button", 25)


def choose(pid, file):
    click(pid, "Analyze data")
    click(pid, "Choose files or folders")
    # The web action returns before native NSOpenPanel begins its modal loop.
    # The independent hosted picker proved why keyboard events must wait here.
    time.sleep(4)
    wait_for_control(pid, "choose-path", str(file), "native NSOpenPanel selection", 20)


def message(pid, prompt):
    wait_for_control(pid, "focus", "Message SOULDEX", "the message editor", 25)
    action(pid, "paste", prompt)
    click(pid, "Send message")


def answer(db, question):
    for owner, chat in conversations(db).items():
        for user, assistant in zip(chat["messages"], chat["messages"][1:]):
            if (user["role"] == "user" and user.get("content")==question and assistant["role"]=="assistant"
                    and assistant.get("state")=="done"):
                return owner, assistant
    return None


def accounting_oracle(files):
    tables = []
    for path, key, amount, currency in zip(files, ("InvoiceToken", "SettlementReference"),
                                            ("InvoiceCents", "PaidMinor"), ("Currency", "CCY")):
        with path.open(newline="", encoding="utf-8") as stream:
            records = list(csv.DictReader(stream))
        table = {r[key]: int(r[amount]) for r in records if r[currency] == "USD"}
        require(len(table) == len(records) == 3, "Expected three unique USD keys per fixture table.")
        tables.append(table)
    left, right = tables
    require(left.keys() == right.keys(), "Independent source key sets differ.")
    ltotal, rtotal = sum(left.values()), sum(right.values())
    differences = [left[key] - right[key] for key in left]
    equal = sum(value == 0 for value in differences)
    return list(map(str, (len(left), len(right), len(differences), ltotal, rtotal, ltotal - rtotal,
                          equal, len(differences) - equal, sum(map(abs, differences)),
                          sum(max(0, v) for v in differences), sum(max(0, -v) for v in differences))))


def run_case(managed, files, expected_difference):
    independent_row = accounting_oracle(files)
    require(independent_row[5] == str(expected_difference), "Fixture does not reproduce the sealed difference.")
    db = managed.active_journal()
    expected_paths = {str(path) for path in files}
    require(not grants(db), "First-use case started with preexisting grants.")
    with managed.opened() as pid:
        # Follow the real sidebar entry point. It selects the new chat and
        # requests focus on its editor even in a fresh workspace.
        progress("open New chat and focus its composer through the visible sidebar")
        click(pid, "New chat")
        if action(pid, "press", "Hide sidebar", strict=False):
            progress("hide the sidebar with its native accessible control")
        for i, file in enumerate(files, 1):
            progress(f"select synthetic invoice source {i} through NSOpenPanel")
            choose(pid, file)

            def selected_grant():
                paths = {path for _, path in grants(db)}
                require(paths <= expected_paths, "The picker granted an unexpected synthetic file.")
                return len(paths) == i and str(file) in paths

            wait_until(selected_grant, f"the new persisted grant for synthetic source {i}")
            wait_until(lambda: any(len(chat.get("datasets", [])) == i for chat in conversations(db).values()),
                       "the selected source saved into a conversation")
        progress("discover and verify exact keys")
        message(pid, KEY)
        owner, key = wait_until(lambda: answer(db, KEY), "the exact key discovery")
        require("InvoiceToken" in key["content"] and "SettlementReference" in key["content"]
                and key.get("data", {}).get("rows") == [["0", "0", "3", "3"]], "Unexpected discovered keys.")
        progress("reconcile the selected invoice rows")
        message(pid, RECONCILE)
        reconciled_owner, reply = wait_until(lambda: answer(db, RECONCILE), "verified reconciliation")
        visible = reply["content"]
        text_fit = any(count in visible and cents in visible for count, cents in (
            ("Reconciled every one of the 3 matched keys", f"Difference (first minus second): **{expected_difference}**"),
            ("הותאמו כל 3 המפתחות", f"הפרש (ראשונה פחות שנייה): **{expected_difference}**"),
        ))
        require(reconciled_owner == owner and text_fit and reply.get("data", {}).get("rows") == [independent_row],
                "The exact native reconciliation disagrees with the sealed result.")
    persisted = conversations(db)
    require(set(grants(db)) == {(owner, path) for path in expected_paths}, "Native grants use a different owner or source.")
    progress("restart the exact package and reread saved grants and receipt")
    with managed.opened():
        require(wait_until(lambda: answer(db, RECONCILE), "the restarted conversation") == (owner, reply),
                "The restarted namespace did not retain the exact result.")
        require(set(grants(db)) == {(owner, path) for path in expected_paths}, "Grants changed on restart.")
    require(conversations(db) == persisted, "Restart changed the stored conversation.")
    return {"source_count": 2, "matched_rows": int(independent_row[2]), "difference_usd_cents": expected_difference,
            "answer_sha256": hashlib.sha256(reply["content"].encode()).hexdigest(),
            "native_window_reopened": True, "saved_receipt_and_grants_reopened": True}


def imported_fixture(path, owner, label):
    with contextlib.closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE conversations(id TEXT, data TEXT)")
        record = {"id": owner, "title": label,
                  "messages": [{"role": "user", "content": label + " marker for release QA."}]}
        db.execute("INSERT INTO conversations VALUES (?,?)", (owner, json.dumps(record)))
        db.commit()
    path.chmod(0o600)


def named_case(managed, ordinary, files, difference, seed, owner, label):
    seed.mkdir()
    fixture = seed / "conversations.sqlite"
    imported_fixture(fixture, owner, label)
    held_digest = sha(fixture)
    progress(f"import {label} into a new namespace")
    managed.command("import", fixture)
    named = managed.state()
    require("namespace" in named and named["release"] == ordinary["release"],
            "Import did not create a named selection on the same executable.")
    named_db = managed.active_journal()
    require(set(conversations(named_db)) == {owner}, "The new namespace did not contain just its own marker.")
    result = run_case(managed, files, difference)
    require(sha(fixture) == held_digest, "Import changed the closed original fixture.")
    progress("roll back to the original ordinary selection")
    managed.command("rollback")
    require(managed.state() == ordinary, "Rollback did not restore the original selection.")
    return named, named_db, result


def distinct_sources(names, sample, work):
    folder = work / "separate-named-sources"
    folder.mkdir()
    invoice, payment = (folder / name for name in names)
    shutil.copyfile(sample / names[0], invoice)
    with (sample / names[1]).open(newline="", encoding="utf-8") as stream:
        rows = list(csv.DictReader(stream))
    rows[0]["PaidMinor"] = str(int(rows[0]["PaidMinor"]) + 37)
    with payment.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    return invoice, payment


def inventory(root):
    entries = {}
    for path in sorted(root.rglob("*")):
        mode = path.lstat().st_mode
        require(stat.S_ISREG(mode) or stat.S_ISDIR(mode), "Unexpected linked or special file in the fixture.")
        entries[str(path.relative_to(root))] = (mode, sha(path) if stat.S_ISREG(mode) else None)
    return entries


def interrupt_restore(managed, snapshot_id):
    # Run the original installer source. Pause only at the selection rename
    # in this disposable home so the parent can terminate that one process.
    launcher_source = managed.kit / "tools" / "desktop.py"
    selection = managed.base / "installation.json"
    stop_before_selection = """
import os
import runpy
import signal
import sys
from pathlib import Path

source, snapshot_id, selection = sys.argv[1:]
assert Path(selection) == Path.home().resolve() / "SOULDEX Local" / "installation.json"
replace = os.replace

def at_selection(staged, destination, *args, **kwargs):
    if Path(destination) == Path(selection):
        print("Synthetic restore reached the pre-commit selection boundary.", flush=True)
        while True:
            signal.pause()
    return replace(staged, destination, *args, **kwargs)

os.replace = at_selection
sys.argv = [source, "restore", snapshot_id]
runpy.run_path(source, run_name="__main__")
"""
    proc = subprocess.Popen(
        [sys.executable, "-IBS", "-c", stop_before_selection,
         str(launcher_source), snapshot_id, str(selection)],
        cwd=managed.kit, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True,
    )
    try:
        readable, _, _ = select.select([proc.stdout], [], [], 90)
        require(bool(readable), "Timed out waiting at the stock restore commit boundary.")
        marker = proc.stdout.readline().strip()
        if not marker:
            _, error = proc.communicate(timeout=5)
            raise RuntimeError("Stock restore exited before the interruption boundary: " + error.strip())
        require(marker == "Synthetic restore reached the pre-commit selection boundary.",
                "Unexpected output before the restore interruption.")
        proc.kill()
        require(proc.wait(timeout=10) == -signal.SIGKILL, "Restore process did not terminate at the test boundary.")
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.communicate(timeout=10)


def check_transactions(managed, ordinary, ordinary_db):
    progress("snapshot the three closed namespaces")
    output = managed.command("backup")
    backup_id = re.search(r"\bSnapshot ([0-9a-f]{32})\b", output)
    require(backup_id is not None, "Stock backup did not report a snapshot identifier.")
    snapshot_id = backup_id[1]
    profiles = managed.base / "profiles"
    backups = managed.base / "backups"
    captured = backups / snapshot_id
    selection = managed.base / "installation.json"

    incompatible = backups / secrets.token_hex(16)
    shutil.copytree(captured, incompatible)
    metadata = incompatible / "snapshot.json"
    incompatible_state = json.loads(metadata.read_bytes())
    incompatible_state["version"] = "0.72.0"
    metadata.write_text(json.dumps(incompatible_state) + "\n", encoding="utf-8")

    original_profiles = {p.name: inventory(p) for p in profiles.iterdir()}
    original_backups = inventory(backups)
    original_selection = selection.read_bytes()

    def originals_unchanged():
        require(all(inventory(profiles / name) == entries for name, entries in original_profiles.items()),
                "Restore changed a pre-existing profile.")
        require(inventory(backups) == original_backups, "Restore changed an existing snapshot.")

    progress("refuse an incompatible 0.72.0 snapshot")
    denied = subprocess.run([managed.launcher, "restore", incompatible.name], cwd=managed.kit,
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
    require(denied.returncode == 1 and "Restore with the matching Desktop version." in denied.stderr,
            "The stock launcher did not refuse the incompatible snapshot version.")
    require(selection.read_bytes() == original_selection
            and {p.name for p in profiles.iterdir()} == original_profiles.keys(),
            "An incompatible snapshot changed the selection or staged a profile.")
    originals_unchanged()

    expected = inventory(captured / "data")
    progress("interrupt the compatible restore just before committing its selection")
    interrupt_restore(managed, snapshot_id)
    require(selection.read_bytes() == original_selection, "Interrupted restore changed the original selection.")
    originals_unchanged()
    abandoned = {p.name for p in profiles.iterdir()} - original_profiles.keys()
    require(len(abandoned) == 1 and inventory(profiles / next(iter(abandoned)) / ".souldex") == expected,
            "Interrupted restore did not leave exactly one fully copied, unselected profile.")

    progress("retry the original stock restore, then return to the original profile")
    managed.command("restore", snapshot_id)
    restored = managed.state()
    require({k: v for k, v in restored.items() if k != "profile"}
            == {k: v for k, v in ordinary.items() if k != "profile"}
            and restored["profile"] not in (original_profiles.keys() | abandoned),
            "The retry did not select one new compatible profile.")
    require(json.loads(selection.read_bytes())["previous"] == ordinary,
            "The retry failed to retain the original selection for rollback.")
    restored_db = managed.active_journal()
    require(inventory(profiles / restored["profile"] / ".souldex") == expected
            and conversations(restored_db) == conversations(ordinary_db)
            and grants(restored_db) == grants(ordinary_db), "The retry duplicated or changed the stored result.")
    require({p.name for p in profiles.iterdir()} == original_profiles.keys() | abandoned | {restored["profile"]},
            "The retry created more than one completed profile.")
    managed.command("rollback")
    require(managed.state() == ordinary, "The stock rollback did not return to the original ordinary profile.")
    originals_unchanged()
    return {
        "incompatible_snapshot_refused": True,
        "interruption": "SIGKILL after stock copy and fsync, before selection rename",
        "original_selection_and_stores_preserved": True,
        "retained_unselected_stage_count": len(abandoned),
        "successful_retry_published_one_copy": True,
        "successful_retry_preserved_all_namespaces": True,
        "retry_receipts_and_grants_exact": True,
        "stock_rollback_returned_original_selection": True,
        "archived_installer_sha256": sha(managed.kit / "tools" / "desktop.py"),
    }


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kit",type=Path)
    args=parser.parse_args()
    require(os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted",
            "Run this UI test on an ephemeral hosted GitHub Actions runner only.")
    require(os.uname().machine == "arm64" and args.kit.resolve(strict=True) == args.kit,
            "Use the exact kit on an Apple silicon macOS runner.")
    home=Path(os.environ["HOME"]).resolve(strict=True)
    runner=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    require(home != runner and home.is_relative_to(runner) and not home.stat().st_mode & 0o077
            and home.stat().st_uid == os.getuid() and str(home) == os.environ.get("CFFIXED_USER_HOME"),
            "Expected the qualification runner's explicit private temporary home.")
    managed=Managed(args.kit,home)
    ordinary=managed.state()
    require("namespace" not in ordinary, "A first-use run must start in the ordinary profile.")
    require(re.fullmatch(r"[0-9a-f]{64}", ordinary["manifest"]), "Unexpected installed manifest pin.")
    installed=managed.base/"releases"/ordinary["release"]
    require(sha(installed/"manifest.json")==ordinary["manifest"], "Installed selection does not match the manifest.")
    ordinary_db=managed.active_journal()
    require(not ordinary_db.exists(), "Ordinary profile has application data before first use.")
    with tempfile.TemporaryDirectory(prefix="native-first-use-",dir=home) as scratch:
        work=Path(scratch)
        managed.command("source", work/"source")
        sample=work/"source"/"souldex"/"examples"/"reconcile"
        names=("01-invoices.csv","02-settlements.csv")
        for case in ("baseline","changed"):
            require(all((sample/case/name).is_file() for name in names), "Expected the pinned invoice fixtures.")
        progress("ordinary workspace")
        baseline=run_case(managed, tuple(sample/"baseline"/name for name in names), 25)
        ordinary_rows, ordinary_grants=conversations(ordinary_db), grants(ordinary_db)
        named,named_db,candidate=named_case(managed,ordinary,tuple(sample/"changed"/name for name in names),0,
                                           work/"named-one",FIXTURE_ID,"Synthetic first named profile")
        named_receipt=(conversations(named_db),grants(named_db))
        other,other_db,second=named_case(managed,ordinary,distinct_sources(names,sample/"changed",work),-37,
                                         work/"named-two",SECOND_FIXTURE_ID,"Synthetic second named profile")
        other_receipt=(conversations(other_db),grants(other_db))
        require(named["namespace"]!=other["namespace"] and len({ordinary_db,named_db,other_db})==3,
                "Expected one ordinary workspace and two distinct named workspaces.")
        seen_owners,seen_paths=set(),set()
        for rows,grant_rows in ((ordinary_rows,ordinary_grants),named_receipt,other_receipt):
            paths={path for _,path in grant_rows}
            require(seen_owners.isdisjoint(rows) and seen_paths.isdisjoint(paths),
                    "An isolated profile shared a conversation or source grant with a different profile.")
            seen_owners.update(rows)
            seen_paths.update(paths)
        with managed.opened():
            require(conversations(ordinary_db)==ordinary_rows and grants(ordinary_db)==ordinary_grants,
                    "The real ordinary window did not reopen its original state.")
        require((conversations(named_db),grants(named_db))==named_receipt, "Reopened ordinary profile changed named data.")
        require((conversations(other_db),grants(other_db))==other_receipt, "Reopened ordinary profile changed second named data.")
        transactions=check_transactions(managed,ordinary,ordinary_db)
    print(json.dumps({"edition":"0.73.0","ordinary":baseline,"named":candidate,"same_version_rollback":True,
                      "second_named":second,"restore_transactions":transactions,"profile_count":3,
                      "installed_release_manifest_sha256":ordinary["manifest"],
                      "installed_executable_sha256":sha(installed/"SOULDEX.app/Contents/MacOS/SOULDEX"),
                      "ordinary_and_named_grant_isolation":True,"native_ui":"real macOS Accessibility and NSOpenPanel",
                      "older_version_upgrade_tested":False}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, KeyError, subprocess.SubprocessError) as error:
        print("Native first-use qualification failed: " + str(error), file=sys.stderr)
        raise SystemExit(1) from None
