"""Render the local evaluation result. No service, script, tracker or remote resource."""
# SPDX-License-Identifier: AGPL-3.0-only
from html import escape


def render(data):
    def h(value):
        return escape(str(value))

    def ms(value):
        return f'{value:,.2f} ms'

    def money(value):
        from decimal import Decimal
        return f'{Decimal(value):,.2f}'

    roles={
        'anonymous_audit':('Anonymous', 'Read the audit'),
        'planner_audit':('Planner','Read the audit'),
        'auditor_verify_source':('Auditor','Verify the source'),
        'planner_verify_source':('Planner','Verify the source'),
        'planner_approve':('Planner','Approve the metric'),
        'reviewer_approve':('Reviewer','Approve the metric'),
        'observer_analysis':('Observer','Run the calculation'),
        'observer_result':('Observer','Open the planner’s result'),
        'planner_analysis':('Planner','Run the calculation'),
        'auditor_audit':('Auditor','Read the audit'),
    }
    rows=''
    for key,status in data['permissions'].items():
        user,action=roles[key]
        outcome={200:'Allowed',401:'Sign in',403:'Denied'}[status]
        rows+=f'<tr><th scope="row">{user}</th><td>{action}</td><td class="s{status}">{outcome} · {status}</td></tr>'
    result='<p>This run used the gateway alone. For the managed finance comparison, use the independently approved standalone worker or a sealed Desktop runtime.</p>'
    recovery='<p>A fresh process verified the source after restore. The auditor was still denied access to it.</p>'
    if 'years' in data:
        older,newer=data['years']
        result=f"""<p>How did net ILS allocations change from fiscal 2024 to 2025?</p>
        <div class="answer"><strong>+{money(data["client_difference_ils"])} ILS</strong>
        <p>Difference computed in the evaluation client from two approved totals. One USD entry and one 2026 entry fall outside both selections.</p></div>
        <div class="years">"""
        for year in (older,newer):
            positions=', '.join(map(str,year['source_lines']))
            result+=f"""<article><h3>FY {h(year["year"])}</h3><b>ILS {money(year["amount_ils"])}</b>
            <p>{h(year["matches"])} of {h(data["rows"])} rows · <code>allocations.csv</code>, lines {positions}, counting the header.</p>
            <details><summary>Receipt and measurement</summary>
            <p>Run request including a local synthetic token · {ms(year["run_wall_ms"])}</p>
            <p>Receipt SHA-256</p><code>{h(year["receipt_sha256"])}</code></details></article>"""
        result+='</div><p>Each receipt matched a separate decimal calculation over the fixture. Repeating the same job returned the same receipt.</p>'
        changed=data['previous_job_after_restore']=='source_unverified'
        prior=('The copied source had a new physical identity. The gateway declined the previous job with HTTP 409 (source_unverified).'
               if changed else 'The gateway could read the previous job after the copy.')
        recovery=f'<p>{prior} A new, authorized job returned <strong>ILS {money(data["recovered"]["amount_ils"])}</strong> for 2025 after the restore. Its receipt was checked independently.</p>'
    audit=data['audit_before_backup']
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Allocation review · SOULDEX Enterprise</title>
<style>
*{{box-sizing:border-box}}body{{margin:0;background:#f8f6ef;color:#103235;font:17px/1.56 -apple-system,BlinkMacSystemFont,Arial,sans-serif}}
main{{max-width:880px;padding:0 5vw 52px;margin:auto}}header,section{{padding:32px 0;border-bottom:1px solid #b7c6bd}}
header{{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}}header span,small{{color:#165f53;font:600 12px/1.5 monospace;text-transform:uppercase;letter-spacing:.05em}}
h1,h2,h3,p{{margin:0}}h1,h2{{font:400 clamp(36px,5vw,64px)/1.05 Georgia,serif;letter-spacing:-.04em;margin:12px 0 22px}}
h2{{font-size:clamp(32px,4vw,43px)}}p{{margin:12px 0}}section p:last-child{{margin-bottom:0}}
.answer{{background:#103235;color:white;padding:24px;margin:24px 0 13px;border-radius:8px}}.answer strong{{font:400 clamp(32px,5vw,54px)/1.08 Georgia,serif;color:#95e3c4}}
.years{{display:grid;grid-template-columns:1fr 1fr;gap:12px}}article{{padding:18px;background:#e6ede5;border-radius:8px;min-width:0}}
article b{{font:400 clamp(23px,3vw,32px) Georgia,serif}}h3{{font-size:15px;color:#006957;margin-bottom:8px}}
code{{font:14px/1.5 monospace;overflow-wrap:anywhere}}summary{{color:#015950;cursor:pointer;min-height:44px;display:list-item;padding:8px 0;font-weight:600}}summary:focus-visible{{outline:3px solid #a7381d}}
table{{width:100%;border-collapse:collapse;font-size:16px}}th,td{{text-align:left;padding:11px 8px;border-bottom:1px solid #c7d1c8}}td:last-child{{text-align:right;font-weight:600}}thead th:last-child{{text-align:right}}
.s200{{color:#005e4a}}.s403,.s401{{color:#9c351e}}footer{{font-size:15px;color:#3c5450;padding-top:18px}}
@media(max-width:600px){{.years{{grid-template-columns:100%}}header,section{{padding:24px 0}}th,td{{padding:10px 3px;font-size:14px;overflow-wrap:anywhere}}td:last-child{{width:30%}}}}
</style></head><body><main>
<header><b>SOULDEX Enterprise</b><span>0.25.0 · Synthetic evaluation</span></header>
<section><small>01 · {h(data["mode"])}</small><h1>Public allocations review</h1>
<p>Recorded result from one local gateway run. The accounts, department and ledger are fictional.</p>{result}</section>
<section><small>02 · Roles</small><h2>Who could act?</h2>
<p>Each request used the local gateway. Protected calls used disposable identities. The anonymous request carried no identity.</p>
<table><thead><tr><th scope="col">Role</th><th scope="col">Action</th><th scope="col">HTTP result</th></tr></thead><tbody>{rows}</tbody></table></section>
<section><small>03 · Recovery</small><h2>What survived the restart?</h2>
<p>The stopped service yielded {data["restored_files"]} files ({data["snapshot_bytes"]:,} bytes). All digests matched after copying. Each of the four audit chains matched the original. Together they held {audit["events"]} events, including {audit["denied"]} denials.</p>
{recovery}
<details><summary>Timing and source fingerprints</summary>
<p>Complete local demonstration · {ms(data["total_wall_ms"])}. Recovery phase · {ms(data["recovery_wall_ms"])}. Times include process startup and depend on this host. They describe a small fixture.</p>
<p>Ledger SHA-256</p><code>{h(data["source_sha256"])}</code>
<p>Gateway SHA-256</p><code>{h(data["gateway_sha256"])}</code>
<p>Anonymous source ZIP SHA-256 · {data["source_offer"]["files"]} files matched the local manifest</p><code>{h(data["source_offer"]["sha256"])}</code>
</details></section>
<footer>SOULDEX · Yochai Akoka. Local pilot with synthetic data. No government affiliation, deployment, service guarantee or external certification is implied.</footer>
</main></body></html>"""
