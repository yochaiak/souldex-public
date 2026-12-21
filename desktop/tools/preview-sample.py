"""Check the four saved sessions against their CSVs, without loading the application."""
import argparse
import csv
import json
from pathlib import Path

EXAMPLE = Path(__file__).resolve().parents[1] / 'examples' / 'reconcile'


def require(ok, reason):
    if not ok:
        raise SystemExit('Check failed — ' + reason)


def read(case, name):
    with (EXAMPLE / case / name).open(encoding='utf-8', newline='') as handle:
        rows = list(csv.DictReader(handle))
    require(len(rows) == 3, case + ' row count')
    return rows


def check(case, turns):
    require(len(turns) == 2 and all(t['dataset'] == case for t in turns), case + ' transcript order')
    left = read(case, '01-invoices.csv')
    right = read(case, '02-settlements.csv')
    keys = []
    for i, a in enumerate(left[0]):
        domain = {row[a] for row in left}
        for j, b in enumerate(right[0]):
            if len(domain) == len(left) and '' not in domain and domain == {row[b] for row in right}:
                keys.append(list(map(str, (i, j, len(left), len(right)))))
    if len(keys) != 1:
        require(case == 'ambiguous' and len(keys) == 4 and turns[0]['rows'] == keys
                and 'rows' not in turns[1], case + ' key ambiguity')
        return '4 possible key matches    No verified total'
    if {r['Currency'] for r in left} | {r['CCY'] for r in right} != {'USD'}:
        require(case == 'mixed' and all('rows' not in t for t in turns)
                and 'No calculation was published' in turns[0]['answer'], case + ' currency refusal')
        return 'USD and EUR               No verified total'
    require(keys == [['0', '0', '3', '3']] and turns[0]['rows'] == keys, case + ' unique key')
    invoices = {r['InvoiceToken']: int(r['InvoiceCents']) for r in left}
    paid = {r['SettlementReference']: int(r['PaidMinor']) for r in right}
    delta = {k: invoices[k] - paid[k] for k in invoices}
    ds = list(delta.values())
    values = [len(invoices), len(paid), len(delta), sum(invoices.values()), sum(paid.values()),
              sum(ds), ds.count(0), len(ds) - ds.count(0), sum(map(abs, ds)),
              sum(max(0, d) for d in ds), sum(max(0, -d) for d in ds)]
    require(turns[1]['rows'] == [list(map(str, values))], case + ' reconciliation receipt')
    differences = ', '.join(f'{key} {v:+}¢' for key, v in delta.items() if v) or 'All matched'
    return f'{values[3]:,}¢ − {values[4]:,}¢ = {values[5]:,}¢'.ljust(26) + differences


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--transcript', action='store_true')
    args = parser.parse_args()
    turns = [json.loads(line) for line in (EXAMPLE / 'receipt.jsonl').read_text(encoding='utf8').splitlines()]
    require(len(turns) == 8, 'saved turn count')
    print('SOULDEX  /  Saved session   ·   CSV cross-check   ·   No native execution\n')
    for i, case in enumerate(['baseline', 'changed', 'mixed', 'ambiguous']):
        pair = turns[2*i:2*i+2]
        print(f'{case:12}  {check(case, pair)}')
        if args.transcript:
            for turn in pair:
                print('\n> ' + turn['question'] + '\n\n' + turn['answer'] + '\n')
    print('\nSee examples/reconcile/README.md for a fresh local run.')


if __name__ == '__main__':
    main()
