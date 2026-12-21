#!/usr/bin/env python3
"""Run a disposable, local SOULDEX Enterprise evaluation. No external issuer, model or user files."""
# SPDX-License-Identifier: AGPL-3.0-only
import argparse
from contextlib import ExitStack, contextmanager
import csv
from decimal import Decimal
import hashlib
import http.client
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

HERE = Path(__file__).resolve().parent
LEDGER = HERE / 'allocations.csv'
SITE = dict(tenant='training', workspace='public-services')
METRIC = 'allocation-total'
ROLES = {'planner':'member','reviewer':'metric_reviewer','auditor':'auditor','observer':'member'}
DIGEST = re.compile('[a-f0-9]{64}')


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def elapsed(start):
    return round((time.perf_counter() - start) * 1000, 2)


def encoded(value):
    return json.dumps(value, separators=(',', ':'), sort_keys=True).encode()


def write_outputs(outputs):
    created = []
    writers = []
    try:
        with ExitStack() as stack:
            # Claim every destination before writing any output bytes.
            for path, content in outputs:
                out = stack.enter_context(path.open('x', encoding='utf-8'))
                created.append((path, os.fstat(out.fileno())))
                writers.append((out, content))
            for out, content in writers:
                out.write(content)
    except BaseException as failure:
        for path, identity in reversed(created):
            try:
                if os.path.samestat(path.lstat(), identity):
                    path.unlink()
            except FileNotFoundError:
                pass
            except OSError as cleanup_error:
                failure.add_note(f'Could not remove incomplete output {path}: {cleanup_error}')
        raise


def snapshot_inventory(folder):
    result = {}
    for entry in folder.rglob('*'):
        require(not entry.is_symlink() and entry.resolve() == entry, 'linked service file')
        require(entry.is_file() or entry.is_dir(), 'unexpected service path')
        if entry.is_file():
            result[entry.relative_to(folder).as_posix()] = digest(entry.read_bytes())
    return result


def cold_copy(source, dest, expected):
    require(not dest.exists() and not dest.is_symlink(), 'restore requires a new folder')
    require(snapshot_inventory(source) == expected, 'source archive mismatch')
    shutil.copytree(source, dest)
    require(snapshot_inventory(dest) == expected, 'restored archive mismatch')


def check_source_offer(root, raw):
    names = (root / 'releases/enterprise-files.txt').read_text().splitlines()
    require(names == sorted(set(names)), 'invalid source manifest')
    with zipfile.ZipFile(BytesIO(raw)) as frozen:
        require(frozen.namelist() == names, 'source file list differs from the gateway')
        for n in names:
            path = root / n
            require(path.resolve() == path and path.is_relative_to(root) and path.is_file(), 'source path')
            require(frozen.read(n) == path.read_bytes(), 'source file differs from the gateway: ' + n)
    return {'files':len(names),'sha256':digest(raw)}


class Service:
    def __init__(self, exe, state, identity, signer, runtime, standalone_digest=None):
        self.exe, self.root, self.identity, self.signer, self.runtime = exe, state, identity, signer, runtime
        self.standalone_digest = standalone_digest

    def admin(self, operation, **fields):
        cmd=[self.exe,'admin',self.root]
        result=subprocess.run(cmd, input=encoded(dict(operation=operation,**fields)),
                              capture_output=True, timeout=20)
        require(result.returncode==0,'local administration failed · '+operation)
        response=json.loads(result.stdout)
        if operation not in ('account','audit'):
            require(response == {'ok':True},'unexpected response · '+operation)
        return response

    @contextmanager
    def running(self):
        command = 'serve-standalone' if self.standalone_digest else 'serve'
        cmd = [self.exe, command, self.root, self.identity, '0']
        if self.runtime:
            cmd.append(self.runtime)
        if self.standalone_digest:
            cmd.append(self.standalone_digest)
        with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as proc:
            try:
                require(select.select([proc.stdout],[],[],125)[0],'gateway readiness timeout')
                address = proc.stdout.readline(100).strip()
                require(re.fullmatch(rb'127\.0\.0\.1:[1-9]\d{0,4}',address),
                        'gateway startup failed · verify the selected runtime, trusted pin and host')
                self.port=int(address.split(b':')[-1])
                expected='managed_quality_pilot' if self.runtime else 'source_integrity_pilot'
                require(self.http('/health')=={'ready':True,'mode':expected},'unexpected gateway mode')
                yield
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=4)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=4)

    def http(self,path,body=None,as_user=None,expect=200):
        conn=http.client.HTTPConnection('127.0.0.1',self.port,timeout=60)
        headers={}
        if as_user:
            require(as_user in ROLES,'unknown sample account')
            headers['Authorization']='Bearer '+self.signer(as_user)
        if body is not None:
            headers['Content-Type']='application/json'
        try:
            conn.request('POST' if body is not None else 'GET',path,
                         None if body is None else encoded(body),headers)
            response=conn.getresponse()
            limit=8*1024**2 if path=='/source' else 256*1024
            data=response.read(limit+1)
            require(len(data)<=limit,'unexpected response size')
            require(response.status in (expect if isinstance(expect,tuple) else (expect,)),
                    f'{path} expected HTTP {expect}, got {response.status}')
            if path=='/source':
                require(response.getheader('Content-Type')=='application/zip','missing source archive')
                return data
            result=json.loads(data)
            if expect==403:
                require(result==dict(error='authorization_denied'), 'unexpected denial')
            return result
        finally:
            conn.close()


def metric(source):
    text=dict(kind='text')
    number=dict(kind='decimal',precision=38,scale=12)
    return dict(name='Net public allocations', source=source,
                schema=[dict(name=n,column_type=t) for n,t in zip(
                  ['entry_id','net_amount','currency','fiscal_year','program'],[text,number,text,number,text])],
                amount_column='net_amount',currency=dict(code='ILS',scale='major',column='currency'),
                period=dict(column='fiscal_year',grain='fiscal_year',value_type=number),record_key='entry_id')


def check_totals(svc, source, active, rows, period, suffix):
    job=dict(SITE, source=source,metric_id=METRIC,metric_version=1,period=period,
             job_id='year-'+period+suffix)
    body=dict(job,idempotency_key=job['job_id'])
    svc.http('/v1/metrics/run',body,'observer',403)
    start=time.perf_counter()
    run=svc.http('/v1/metrics/run',body,'planner')
    ms=elapsed(start)
    require(run.get('state')=='completed' and run.get('definition_sha256')==active['definition_sha256'],
            'finance run failed · '+str(run.get('state')))
    require(svc.http('/v1/metrics/status',job,'planner')==run, 'saved result differs')
    require(svc.http('/v1/metrics/run',body,'planner')==run, 'repeated job diverged')
    svc.http('/v1/metrics/status',job,'observer',403)
    receipt=run['receipt_sha256']
    require(DIGEST.fullmatch(receipt), 'receipt key')
    artifact=(svc.root/'receipts'/(receipt+'.json')).read_bytes()
    require(digest(artifact)==receipt, 'receipt digest mismatch')
    evidence=json.loads(artifact)
    chosen=[(i,r) for i,r in enumerate(rows,2) if r['currency']=='ILS' and r['fiscal_year']==period]
    total=sum(Decimal(r['net_amount']) for i,r in chosen)
    expected=dict(version=source['version'],period=period,currency='ILS',scale='major',
                  total=str(len(rows)),distinct_keys=str(len(rows)),matched=str(len(chosen)),
                  excluded=str(len(rows)-len(chosen)),present=str(len(chosen)),missing='0',sum=f'{total:.12f}')
    require(expected==run['result']==evidence['report'], 'independent total mismatch')
    require(evidence['definition_sha256']==active['definition_sha256'] and
            evidence['metric_id']==METRIC and evidence['metric_version']==1, 'metric binding')
    return dict(year=period,amount_ils=f'{total:.2f}',source_lines=[i for i,r in chosen],
                matches=len(chosen),excluded=len(rows)-len(chosen),receipt_sha256=receipt,
                runtime_sha256=evidence['runtime_sha256'],run_wall_ms=ms)


def audit_snapshot(svc, roles):
    snapshots={}
    for account,scope in roles.items():
        chain=svc.admin('audit',scope=scope,after=0,limit=1000)
        require(chain['head']['count']==len(chain['events']),'incomplete audit')
        snapshots[account]=chain
    return snapshots


def evaluate(args,work):
    started=time.perf_counter()
    base=args.root.resolve(strict=True)
    exe=(args.binary or base/'bin/souldex-enterprise').resolve(strict=True)
    # The original gateway test fixture creates fresh, local, short-lived
    # identities with OpenSSL. It never contacts the issuer URI.
    sys.path.insert(0,str(base/'crates/enterprise/tests'))
    from gateway_http import issuer, ISSUER
    identity, signer=issuer(work)
    runtime=args.standalone_runtime
    if args.app is not None:
        runtime=args.app.resolve(strict=True)/'Contents/Resources/DataRuntime'
    svc=Service(exe,work/'service',identity,signer,runtime,args.standalone_digest)
    roles={}
    for name,role in ROLES.items():
        actor=svc.admin('account',tenant=SITE['tenant'],issuer=ISSUER,subject=name,enabled=True)['actor']
        roles[name]=dict(SITE,actor=actor)
        svc.admin('role',scope=roles[name],role=role,enabled=True)
    raw=LEDGER.read_bytes()
    rows=list(csv.DictReader(StringIO(raw.decode('utf-8'))))
    require(len(rows)==8 and len({r['entry_id'] for r in rows})==8, 'invalid fixture')
    source=dict(id='allocations', version=digest(raw), acl_revision=1)
    with (svc.root/'objects'/source['version']).open('xb') as out:
        out.write(raw)
    svc.admin('source',**SITE,source=source,valid_until=int(time.time())+1800)
    for name in ('planner','reviewer','observer'):
        svc.admin('grant',scope=roles[name],source=source,read=True,analyze=name=='planner',export=False)
    details=dict(SITE,source=source)
    audit=dict(SITE,after=0,limit=20)
    result=dict(fixture='Synthetic public allocations', rows=len(rows), source_sha256=source['version'],
                gateway_sha256=digest(exe.read_bytes()),sample_roles=ROLES,
                mode='managed finance' if runtime else 'source integrity only')
    with svc.running():
        result['startup_and_setup_ms']=elapsed(started)
        result['source_offer']=check_source_offer(base,svc.http('/source'))
        svc.http('/v1/audit/events',audit,None,401)
        svc.http('/v1/audit/events',audit,'planner',403)
        verify=dict(details,job_id='verify-original',idempotency_key='verify-original')
        svc.http('/v1/jobs/verify-source',verify,'auditor',403)
        verified=svc.http('/v1/jobs/verify-source',verify,'planner')
        require(verified['verified_sha256']==source['version'],'object digest')
        result['permissions']={'anonymous_audit':401,'planner_audit':403,'auditor_verify_source':403,
                               'planner_verify_source':200}
        if runtime:
            declaration=metric(source)
            proposal=svc.http('/v1/metrics/propose',dict(SITE,id=METRIC,expected_version=None,
                                                        definition=declaration),'planner')
            require(proposal['definition']==declaration and not proposal['active'],'proposal')
            lookup=dict(details,id=METRIC,version=1)
            confirm=dict(lookup,definition_sha256=proposal['definition_sha256'])
            svc.http('/v1/metrics/approve',confirm,'planner',403)
            require(svc.http('/v1/metrics/review',lookup,'reviewer')==proposal,'review')
            active=svc.http('/v1/metrics/approve',confirm,'reviewer')
            require(active['active'] and active['reviewer']==roles['reviewer']['actor']
                    and active['owner']==roles['planner']['actor'], 'reviewer separation')
            result['permissions'].update(planner_approve=403,reviewer_approve=200,observer_analysis=403,
                                         observer_result=403,planner_analysis=200)
            result['years']=[check_totals(svc,source,active,rows,p,'-baseline') for p in ('2024','2025')]
            delta=Decimal(result['years'][1]['amount_ils'])-Decimal(result['years'][0]['amount_ils'])
            require(delta==Decimal('2000.00'),'unexpected fixture change')
            result['client_difference_ils']=f'{delta:.2f}'
        audit_read=svc.http('/v1/audit/events',audit,'auditor')
        require(audit_read['events'],'empty audit')
        result['permissions']['auditor_audit']=200
    chains=audit_snapshot(svc,roles)
    events=[e for account in chains.values() for e in account['events']]
    require(any(e['outcome']=='denied' for e in events),'missing audit denial')
    result['audit_before_backup']={'events':len(events),'denied':sum(e['outcome']=='denied' for e in events)}
    inventory=snapshot_inventory(svc.root)
    result['snapshot_bytes']=sum((svc.root/name).stat().st_size for name in inventory)
    started_recovery=time.perf_counter()
    cold_copy(svc.root,work/'snapshot',inventory)
    cold_copy(work/'snapshot',work/'recovered',inventory)
    svc.root=work/'recovered'
    require(chains==audit_snapshot(svc,roles),
            'restored audit differs')
    with svc.running():
        recovered=dict(details,job_id='verify-recovered',idempotency_key='verify-recovered')
        require(svc.http('/v1/jobs/verify-source',recovered,'planner')['verified_sha256']==source['version'],
                'restored object unavailable')
        svc.http('/v1/jobs/verify-source',recovered,'auditor',403)
        if runtime:
            require(svc.http('/v1/metrics/list',dict(details,limit=20),'planner')==[active],
                    'restored approved metric differs')
            old_job=dict(details,metric_id=METRIC,metric_version=1,period='2025',job_id='year-2025-baseline')
            prior=svc.http('/v1/metrics/status',old_job,'planner',expect=(200,409))
            if prior.get('error')=='source_unverified':
                result['previous_job_after_restore']='source_unverified'
            else:
                require(prior.get('receipt_sha256')==result['years'][1]['receipt_sha256'],
                        'restored previous receipt diverged')
                result['previous_job_after_restore']='original receipt readable'
            result['recovered']=check_totals(svc,source,active,rows,'2025','-after-recovery')
            require(result['recovered']['amount_ils']==result['years'][1]['amount_ils'],
                    'restored result differs')
    result['restored_files']=len(inventory)
    result['recovery_wall_ms']=elapsed(started_recovery)
    result['total_wall_ms']=elapsed(started)
    return result


def check_result_paths(parser, report, html):
    outputs = []
    for option, path in (("--report", report), ("--html", html)):
        if path is None:
            continue
        if path.exists() or path.is_symlink():
            parser.error(f"{option} requires a new output file")
        if not path.parent.is_dir():
            parser.error(f"{option} requires an existing output directory")
        outputs.append(path.resolve())
    if len(outputs) == 2 and outputs[0] == outputs[1]:
        parser.error("--report and --html need distinct output files")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,default=HERE.parents[1],help='matching SOULDEX source root')
    parser.add_argument('--binary',type=Path,help='Enterprise executable')
    worker=parser.add_mutually_exclusive_group()
    worker.add_argument('--app',type=Path,help='sealed SOULDEX.app for the managed finance exercise')
    worker.add_argument('--standalone-runtime',type=Path,help='approved absolute standalone worker path')
    parser.add_argument('--standalone-digest',metavar='SHA256',help='separately approved worker manifest SHA-256')
    parser.add_argument('--html',type=Path,help='save a new offline result page')
    parser.add_argument('--report',type=Path,help='save a new synthetic result JSON outside the service')
    args=parser.parse_args()
    check_result_paths(parser, args.report, args.html)
    if args.standalone_runtime is None:
        if args.standalone_digest is not None:
            parser.error('--standalone-digest requires --standalone-runtime')
    elif (not args.standalone_runtime.is_absolute() or args.standalone_digest is None
          or not DIGEST.fullmatch(args.standalone_digest)):
        parser.error('standalone mode requires an absolute runtime path and a trusted lowercase SHA-256')
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='enterprise-eval-') as scratch:
        work=Path(scratch).resolve()
        os.environ['HOME']=str(work)
        os.environ['TMPDIR']=str(work)
        os.environ['SOULDEX_LOCAL_ONLY']='1'
        result=evaluate(args,work)
    outputs = []
    if args.report:
        content = json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + '\n'
        outputs.append((args.report, content))
    if args.html:
        sys.path.insert(0,str(HERE))
        from render_result import render
        outputs.append((args.html, render(result)))
    write_outputs(outputs)
    print(json.dumps(result,indent=2))


if __name__=='__main__':
    main()
