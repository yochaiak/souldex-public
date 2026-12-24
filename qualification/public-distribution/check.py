"""Verify the advertised SOULDEX source distributions without GitHub credentials."""

from hashlib import sha256
from html.parser import HTMLParser
from io import BytesIO
import json
import re
import sys
from urllib.request import Request, urlopen
from zipfile import ZipFile

REPO = "yochaiak/souldex-public"
SITE = "https://yochaiak.github.io/souldex-public/"
API = f"https://api.github.com/repos/{REPO}/"
DOWNLOAD = f"https://github.com/{REPO}/releases/download/"
MAX_BYTES = 64 * 1024 * 1024
DESKTOP = "desktop-v0.74.0"
ENTERPRISE = "enterprise-v0.23.0"
LINUX = "enterprise-v0.24.0"
CONNECTOR = "enterprise-v0.25.0"
QUEUE = "enterprise-v0.26.0"
PERSONNEL = "enterprise-v0.27.0"
SAFETY = "enterprise-v0.28.0"
GUIDED = "SOULDEX-Desktop-0.74.0-macos-source-setup"
DESKTOP_SET = "SOULDEX-Desktop-0.74.0"
ENTERPRISE_SET = "SOULDEX-Enterprise-0.23.0"
LINUX_SET = "SOULDEX-Enterprise-0.24.0"
CONNECTOR_SET = "SOULDEX-Enterprise-0.25.0"
QUEUE_SET = "SOULDEX-Enterprise-0.26.0"
PERSONNEL_SET = "SOULDEX-Enterprise-0.27.0"
SAFETY_SET = "SOULDEX-Enterprise-0.28.0"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return sha256(data).hexdigest()


def get(url):
    request = Request(url, headers={"User-Agent": "SOULDEX-public-distribution-check/1.0"})
    with urlopen(request, timeout=30) as response:
        require(response.geturl().startswith("https://") and response.status == 200, f"Invalid response for {url}")
        data = response.read(MAX_BYTES + 1)
    require(len(data) <= MAX_BYTES, f"Unexpected response size for {url}")
    return data


class Page(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.links = set()
        self.lang = None
        self.feed(source)

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "a" and "href" in values:
            self.links.add(values["href"])
        elif tag == "html":
            self.lang = values.get("lang")


def release_files(tag, manifests):
    release = json.loads(get(API + "releases/tags/" + tag))
    require(release["tag_name"] == tag and not release["draft"] and not release["prerelease"],
            f"Expected published stable source release {tag}")
    assets = {item["name"]: item for item in release["assets"]}
    seen = {}

    def verify(name):
        info = assets.get(name)
        require(info is not None and info["state"] == "uploaded", f"Missing released asset {name}")
        expected_url = DOWNLOAD + tag + "/" + name
        require(info["browser_download_url"] == expected_url, f"Asset URL mismatch for {name}")
        payload = get(expected_url)
        require(sha(payload) == info["digest"].removeprefix("sha256:") and len(payload) == info["size"],
                f"Public bytes differ from GitHub release metadata for {name}")
        return payload

    for checksum_name in manifests:
        rows = verify(checksum_name).decode("ascii").splitlines()
        eligible = set()
        for row in rows:
            parsed = re.fullmatch(r"([a-f0-9]{64})  ([A-Za-z0-9._-]+)", row)
            require(parsed is not None, "Malformed release checksum row")
            checksum, name = parsed.groups()
            require(name not in eligible and name not in manifests, f"Unexpected checksum entry {name}")
            eligible.add(name)
            if name not in seen:
                seen[name] = verify(name)
            require(sha(seen[name]) == checksum, f"Checksum mismatch for {name}")
    require(set(assets) == {*seen, *manifests}, f"Untracked assets in stable release {tag}")
    return seen


def check_host_requirements(mac_zip, enterprise_zip):
    with ZipFile(BytesIO(mac_zip)) as mac:
        guide = mac.read(GUIDED + "/MAC.md").decode()
        quick = mac.read(GUIDED + "/README.md").decode()
        require(all(phrase in guide for phrase in ("Apple silicon", "24 GiB", "macOS 26 SDK", "Python 3.11")),
                "Guided kit no longer agrees with the documented Mac build requirements")
        require("./SOULDEX.command setup" in quick and "./SOULDEX.command open" in quick,
                "Mac quickstart commands changed")
    with ZipFile(BytesIO(enterprise_zip)) as enterprise:
        operators = [name for name in enterprise.namelist() if name.endswith("/evaluation/enterprise/OPERATIONS.md")]
        require(len(operators) == 1, "Expected a single Enterprise operator guide")
        operator = enterprise.read(operators[0]).decode().lower()
        require("apple silicon" in operator and "managed" in operator and "synthetic" in operator,
                "Enterprise receiver requirements need review")


def check_linux_scope(linux_files, stem):
    with (ZipFile(BytesIO(linux_files[stem + "-source.zip"])) as kit,
          ZipFile(BytesIO(linux_files[stem + "-gateway-source.zip"])) as offer):
        root = "souldex-enterprise/"
        operations = kit.read(root + "evaluation/enterprise/OPERATIONS.md").decode()
        require("Linux x86-64" in operations and "Linux gateway startup with a managed runtime is refused" in operations,
                "Linux gateway and managed-worker scopes differ from the operator guide")
        inventory = kit.read(root + "releases/enterprise-files.txt").decode().splitlines()
        require(offer.namelist() == inventory
                and all(offer.read(name) == kit.read(root + name) for name in inventory),
                "Linux gateway corresponding source is not byte-identical to the kit")


def check():
    desktop_files = release_files(DESKTOP, (DESKTOP_SET + "-SHA256SUMS.txt",))
    enterprise_files = release_files(ENTERPRISE, (ENTERPRISE_SET + "-SHA256SUMS.txt",))
    linux_files = release_files(LINUX, (LINUX_SET + "-SHA256SUMS.txt",))
    check_host_requirements(desktop_files[GUIDED + ".zip"], enterprise_files[ENTERPRISE_SET + "-source.zip"])
    check_linux_scope(linux_files, LINUX_SET)
    connector_files = release_files(CONNECTOR, (CONNECTOR_SET + "-SHA256SUMS.txt",))
    check_linux_scope(connector_files, CONNECTOR_SET)
    with ZipFile(BytesIO(connector_files[CONNECTOR_SET + "-source.zip"])) as package:
        operator = package.read("souldex-enterprise/evaluation/enterprise/OPERATIONS.md").decode()
        restore = package.read("souldex-enterprise/crates/enterprise/RESTORE-RECONNECT.md").decode()
        require("Synthetic connector path" in operator and "Prepare a stopped 0.24.0 copy" in restore,
                "Enterprise connector and stopped-copy upgrade scope differ from the operator guide")

    queue_files = release_files(QUEUE, (QUEUE_SET + "-SHA256SUMS.txt",))
    check_linux_scope(queue_files, QUEUE_SET)
    with ZipFile(BytesIO(queue_files[QUEUE_SET + "-source.zip"])) as package:
        operator = package.read("souldex-enterprise/evaluation/enterprise/OPERATIONS.md").decode()
        deployment = package.read("souldex-enterprise/crates/enterprise/DEPLOYMENT.md").decode()
        require("Managed pending work and recovery" in operator and "pending_per_tenant" in deployment,
                "Enterprise queue and recovery scope differ from the operator guide")

    personnel_files = release_files(PERSONNEL, (PERSONNEL_SET + "-SHA256SUMS.txt",))
    check_linux_scope(personnel_files, PERSONNEL_SET)
    with ZipFile(BytesIO(personnel_files[PERSONNEL_SET + "-source.zip"])) as package:
        root = "souldex-enterprise/"
        evaluation = package.read(root + "evaluation/enterprise/README.md").decode()
        restore = package.read(root + "crates/enterprise/RESTORE-RECONNECT.md").decode()
        require("Reconcile personnel and payments" in evaluation and "Prepare a stopped 0.26.0 finance copy" in restore
                and root + "crates/enterprise/tests/personnel_workflow_http.py" in package.namelist(),
                "Enterprise personnel workflow or stopped-copy upgrade guide is missing")

    safety_files = release_files(SAFETY, (SAFETY_SET + "-SHA256SUMS.txt",))
    check_linux_scope(safety_files, SAFETY_SET)
    with ZipFile(BytesIO(safety_files[SAFETY_SET + "-source.zip"])) as package:
        root = "souldex-enterprise/"
        pilot = package.read(root + "docs/ENTERPRISE-PILOT.md").decode()
        restore = package.read(root + "crates/enterprise/RESTORE-RECONNECT.md").decode()
        require("Check tenant separation, crash recovery and queue limits" in pilot and "Prepare a stopped 0.27.0 finance copy" in restore
                and root + "crates/enterprise/tests/safety_boundaries_http.py" in package.namelist(),
                "Enterprise safety tests or stopped-copy upgrade guide are missing")

    source_links = {
        DESKTOP: (GUIDED + ".zip", DESKTOP_SET + "-SHA256SUMS.txt"),
        ENTERPRISE: (ENTERPRISE_SET + "-source.zip", ENTERPRISE_SET + "-SHA256SUMS.txt"),
        LINUX: (LINUX_SET + "-source.zip", LINUX_SET + "-SHA256SUMS.txt"),
        CONNECTOR: (CONNECTOR_SET + "-source.zip", CONNECTOR_SET + "-SHA256SUMS.txt"),
        QUEUE: (QUEUE_SET + "-source.zip", QUEUE_SET + "-SHA256SUMS.txt"),
        PERSONNEL: (PERSONNEL_SET + "-source.zip", PERSONNEL_SET + "-SHA256SUMS.txt"),
        SAFETY: (SAFETY_SET + "-source.zip", SAFETY_SET + "-SHA256SUMS.txt"),
    }
    routes = (
        ("", "en", (DESKTOP, ENTERPRISE)),
        ("he/", "he", (DESKTOP, ENTERPRISE)),
        ("desktop/", "en", (DESKTOP,)),
        ("enterprise/", "en", (ENTERPRISE, LINUX, CONNECTOR, QUEUE, PERSONNEL, SAFETY)),
        ("he/enterprise/", "he", (ENTERPRISE, LINUX, CONNECTOR, QUEUE, PERSONNEL, SAFETY)),
    )
    for route, lang, expected in routes:
        page = Page(get(SITE + route).decode())
        require(page.lang == lang, f"Wrong language for {route or '/'}")
        for tag in expected:
            require({DOWNLOAD + tag + "/" + item for item in source_links[tag]} <= page.links,
                    f"Missing qualified download or checksums on {route or '/'} for {tag}")
        require(not any(url.lower().endswith((".dmg", ".pkg")) for url in page.links),
                "Site offers a signed installer before its tracked gate")
    signing = json.loads(get(API + "issues/2"))
    require(signing["state"] == "open" and "blocked" in {label["name"] for label in signing["labels"]},
            "Update the release audit when the signed-installer gate changes")

    release_sets = (desktop_files, enterprise_files, linux_files, connector_files, queue_files, personnel_files, safety_files)
    total_assets = sum(len(assets) + 1 for assets in release_sets)
    print(f"Verified {total_assets} public GitHub assets against checksums and {len(routes)} download pages.")
    print("Confirmed the Mac source requirements, Enterprise Linux scope and the signed-installer gate.")


if __name__ == "__main__":
    try:
        check()
    except (ValueError, OSError, KeyError) as error:
        print(f"Public distribution verification failed: {error}", file=sys.stderr)
        sys.exit(1)
