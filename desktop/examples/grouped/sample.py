"""Cross-check two synthetic tables in whole USD cents. No app or model required."""
# SPDX-License-Identifier: AGPL-3.0-only
import csv
import hashlib
import os
from pathlib import Path
import stat
import sys


def read_fixture(name, size, digest):
    """Only read the original small file next to this script."""
    path = Path(__file__).resolve().parent / name
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags), 'rb') as stream:
        meta = os.fstat(stream.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_size != size:
            raise ValueError
        raw = stream.read(size + 1)
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError
    return list(csv.DictReader(raw.decode('ascii').splitlines()))


def main():
    if len(sys.argv) != 1 or not (sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode):
        raise SystemExit('Run python3.11 -IBS sample.py with no arguments.')
    invoices = read_fixture('A-Expected obligations.csv', 1129,
                            'cd7f2b8b626877010c2c92d0167f657b55e27693874bf013da50ab69fa825fd5')
    payments = read_fixture('Z-Received payments.csv', 1775,
                            '345c37c3982baea411eff2e46583dc476fdd68b639ac72ae97a1a8ced4ddff48')
    due = {}
    for invoice in invoices:
        key = invoice['InvoiceId']
        if not key or key in due or invoice['CCY'] != 'USD':
            raise ValueError
        due[key] = int(invoice['ExpectedMinor'])
    groups = {key: [] for key in due}
    for payment in payments:
        if payment['Currency'] != 'USD' or payment['InvoiceRef'] not in due:
            raise ValueError
        groups[payment['InvoiceRef']].append(int(payment['PaidMinor']))

    # Empty groups contribute zero. Each invoice contributes its expectation once.
    deltas = {key: sum(groups[key]) - due[key] for key in due}
    unused = [k for k in due if not groups[k]]
    details = sorted(k for k in due if deltas[k] or not groups[k])
    paid = sum(int(row['PaidMinor']) for row in payments)
    expected = sum(int(row['ExpectedMinor']) for row in invoices)
    if sum(deltas.values()) != paid - expected:
        raise ValueError

    print('Independent arithmetic on synthetic data · USD cents')
    print(f'{len(payments)} payments · {len(due)} invoices · {len(unused)} invoices without payments')
    print(f'{paid} received − {expected} expected = {paid - expected} cents')
    print(f'{sum(d != 0 for d in deltas.values())} different amounts · {sum(map(abs, deltas.values()))} cents in absolute differences')
    print(f'First {len(details[:32])} of {len(details)} invoices with a difference or no payments')
    print('Invoice    Rows            Received            Expected    Difference')
    for key in details[:32]:
        print(f'{key}  {len(groups[key]):>5}  {sum(groups[key]):>18}  {due[key]:>18}  {deltas[key]:>12}')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, csv.Error):
        raise SystemExit('Cannot verify both original CSVs. Extract a fresh copy of this example.') from None
