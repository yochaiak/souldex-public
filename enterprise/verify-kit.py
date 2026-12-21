"""Compare an extracted kit against its local inventory, excluding later output files."""
# SPDX-License-Identifier: AGPL-3.0-only
from pathlib import Path
from hashlib import sha256
import re

root=Path(__file__).resolve().parent
checks=(root/'FILES.sha256').read_text().splitlines()
seen=set()
for row in checks:
    expected,sep,name=row.partition('  ')
    path=root/name
    if not sep or not re.fullmatch('[0-9a-f]{64}',expected) or name in seen or not name:
        raise SystemExit('Invalid inventory')
    if (not path.is_relative_to(root) or path.resolve()!=path or not path.is_file()
            or sha256(path.read_bytes()).hexdigest()!=expected):
        raise SystemExit('Inventory mismatch · '+name)
    seen.add(name)
if not {'LICENSE','Cargo.lock','evaluation/enterprise/pilot.py'}.issubset(seen):
    raise SystemExit('Incomplete kit')
print('Matched',len(seen),'listed files. Authenticate the package separately.')
