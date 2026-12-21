"""Validate sign-off presence on a complete local commit range. Standard library only."""
import re
import subprocess
import sys

SHA = re.compile(r"(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})")
PERSON = re.compile(r"([^<>\n]+) <([^<>\s@]+@[^<>\s@]+)>")


def git(*args, stdin=None):
    return subprocess.run(["git", "--no-replace-objects", *args], input=stdin, check=True,
                          encoding="utf-8", stdout=subprocess.PIPE).stdout


def signed(author, committer, trailers):
    for line in trailers.splitlines():
        field, _, name = line.partition(":")
        if field.casefold() != "signed-off-by":
            continue
        name = name.strip()
        if PERSON.fullmatch(name) and name in (author, committer):
            return True
    return False


def verify(base, head):
    if not all(SHA.fullmatch(x) for x in (base, head)):
        raise SystemExit("Provide two full commit IDs.")
    if git("rev-parse", "--is-shallow-repository").strip() != "false":
        raise SystemExit("Use a complete checkout to check all commits.")
    for rev in (base, head):
        if git("cat-file", "-t", rev).strip() != "commit":
            raise SystemExit("A revision is not a commit.")
    missing = []
    revs = git("rev-list", "--no-merges", base+".."+head).splitlines()
    for rev in revs:
        author, committer, message = git("show", "-s", "--no-show-signature",
            "--format=%an <%ae>%x00%cn <%ce>%x00%B", rev).split("\x00", 2)
        trailers = git("interpret-trailers", "--parse", stdin=message)
        if not signed(author, committer, trailers):
            missing.append(rev[:12])
    if missing:
        raise SystemExit("Missing matching DCO sign-off on " + ", ".join(missing))
    print("Sign-off trailer check passed for", len(revs), "non-merge commits.")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        a, b = "One <one@example.org>", "Two <two@example.org>"
        if [signed(a, b, line) for line in ["Signed-off-by: "+a, "Signed-off-by: "+b,
                "Signed-off-by: Someone <x@example.org>", "Reviewed-by: "+a, ""]] != [
                True, True, False, False, False]:
            raise SystemExit("Sign-off self-test failed.")
        print("Five sign-off cases passed.")
    elif len(sys.argv) == 3:
        verify(*sys.argv[1:])
    else:
        raise SystemExit("Usage: python3 -B .github/check_dco.py BASE_SHA HEAD_SHA")
