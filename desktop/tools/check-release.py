"""Check source inputs and optionally qualify the local Mac build without publication."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse,csv,hashlib,json,os,re,subprocess,sys,tomllib

ROOT=Path(__file__).resolve().parents[1]
APP=ROOT/'apps/desktop'
NATIVE=APP/'src-tauri'
R=ROOT/'releases'
PY=sys.executable


def require(ok,reason):
    if not ok:
        raise SystemExit(reason)


def run(*args,cwd=ROOT,capture=False,**env):
    output=subprocess.check_output if capture else subprocess.check_call
    return output(list(map(str,args)),cwd=cwd,env={**os.environ,**env},text=True)


def pins():
    rows=list(csv.DictReader((R/'dependencies.csv').read_text().splitlines()))
    require(all(r['declared_license_or_pointer'] and r['evidence'] for r in rows),'missing license evidence')
    declared=lambda k: {(r['package'],r['version']) for r in rows if r['ecosystem']==k}
    require(len(rows)==len({tuple(r.values()) for r in rows}),'duplicate dependency row')
    require({r['ecosystem'] for r in rows}=={'Cargo','npm','PyPI'},'dependency ecosystem drift')
    scopes={}
    registries=set()
    for lock in ['Cargo.lock','apps/desktop/src-tauri/Cargo.lock','crates/workbench/Cargo.lock']:
        for dep in tomllib.loads((ROOT/lock).read_text())['package']:
            if 'source' in dep:
                require(dep['source'].startswith('registry+') and len(dep['checksum'])==64,'unlocked dependency')
                registries.add((dep['name'],dep['version']))
                scopes.setdefault((dep['name'],dep['version']),set()).add(lock)
    ledger=[r for r in rows if r['ecosystem']=='Cargo']
    require(len(registries)==len(ledger) and registries==declared('Cargo'),'Cargo dependency list drift')
    for row in ledger:
        require(row['lockfile_or_scope']==' | '.join(sorted(scopes[row['package'],row['version']])),'Cargo lock scope drift')
    npm=json.loads((APP/'package-lock.json').read_text())['packages']
    require({(n,item['version']) for n,item in npm.items() if n}=={
        (r['lockfile_or_scope'].split()[0],r['version']) for r in rows if r['ecosystem']=='npm'},'npm drift')
    require(all('integrity' in meta for n,meta in npm.items() if n),'unlocked npm dependency')
    for scope in ['data','office']:
        requirements=(APP/'scripts'/(scope+'-requirements.txt')).read_text().splitlines()
        require(set(requirements)=={r['package']+'=='+r['version'] for r in rows
            if r['ecosystem']=='PyPI' and r['lockfile_or_scope']==scope},'Python '+scope+' dependency drift')
    scripts=json.loads((R/'data-runtime.json').read_text())['files']
    for name,digest in scripts.items():
        require(hashlib.sha256((APP/'scripts'/name).read_bytes()).hexdigest()==digest,'reader drift '+name)
    for rule in (ROOT/'adapters/workbench.sha256').read_text().splitlines():
        digest,name=rule.split('  ')
        require(hashlib.sha256((ROOT/name).read_bytes()).hexdigest()==digest,'adapter drift')
    extracts=APP/'src/chat/pantheon-local'
    for row in json.loads((extracts/'provenance.json').read_text())['files']:
        require(hashlib.sha256((extracts/row['localFile']).read_bytes()).hexdigest()==row['localSHA256'],'local extract drift')
    print('Verified',len(rows),'lock and license entries plus local helper and data pins.')


def source():
    names=(R/'desktop-files.txt').read_text().splitlines()
    require(names==sorted(set(names)) and {'LICENSE','RIGHTS.md','SUPPORT.md','.github/FUNDING.yml'}<=set(names),
            'invalid source manifest')
    reviewed=set(names)
    roots={'engine','workbench','runtime_layout.rs','data_python.rs'}
    helpers={'check-release.py','migrate-history.py','package-workbench','prepare-data','prepare-engine.py',
             'prepare-office','preview-sample.py','source_kit.py','workbench_bundle.py'}
    for name in names:
        member=Path(name)
        p=ROOT/name
        require(not member.is_absolute() and p.resolve()==p and p.is_file() and member.as_posix()==name
                and not set(member.parts)&{'.git','.private','node_modules','target','dist','__pycache__','.env'}
                and not name.endswith(('.traineddata','.sqlite','.key','.pem','.pyc','.dylib','.whl','.so')),
                'unsafe or missing source '+name)
        if member.parts[0]=='crates':
            require(len(member.parts)>1 and member.parts[1] in roots,'unreviewed crate '+name)
        if member.parts[0]=='tools':
            require(len(member.parts)==2 and member.name in helpers,'unreviewed source helper '+name)
        if member.parts[0]=='evaluation':
            require(name=='evaluation/tokencheck.py','unexpected evaluation component')
    if (ROOT/'.git').exists():
        actual=set(run('git','ls-files','--cached','--others','--exclude-standard','-z',capture=True).split('\0')[:-1])
    else:
        actual=set()
        for folder,dirs,files in os.walk(ROOT):
            for sub in list(dirs):
                p=Path(folder)/sub
                if p.is_symlink():
                    if p!=ROOT/'SOULDEX.app':actual.add(p.relative_to(ROOT).as_posix())
                    dirs.remove(sub)
                elif sub in {'target','node_modules','.private','dist','.venv','__pycache__'} or p==NATIVE/'gen':
                    dirs.remove(sub)
            for name in files:
                if name!='.DS_Store' and not name.endswith('.pyc'):
                    actual.add((Path(folder)/name).relative_to(ROOT).as_posix())
    require(actual==reviewed,'Review source manifest delta '+str(sorted(actual^reviewed)[:6]))
    workspace=tomllib.loads((ROOT/'Cargo.toml').read_text())['workspace']
    require(workspace['members']==['crates/engine'],'unexpected root workspace members')
    release=json.loads((R/'compatibility.json').read_text())
    versions=[json.loads(p.read_text())['version'] for p in (APP/'package.json',NATIVE/'tauri.conf.json')]
    for directory in ['apps/desktop/src-tauri','crates/workbench','crates/engine']:
        dep=tomllib.loads((ROOT/directory/'Cargo.toml').read_text())
        require(dep['package']['license']=='AGPL-3.0-only','wrong license')
        if directory.endswith(('src-tauri','workbench')):
            versions.append(dep['package']['version'])
            if directory.endswith('src-tauri'):
                require(dep['dependencies']['soul-runtime']==dict(path='../../../vendor/soul-runtime'),'bad pin')
    require(set(versions)=={release['desktop']}=={release['workbench']},'Desktop/Workbench drift')
    require(release['soul-runtime']==json.loads((R/'engine.lock').read_text())['version'],'Engine drift')
    run(PY,'-IBS','tools/prepare-engine.py')
    run(PY,'-IBS','tools/migrate-history.py','--self-test')
    run(PY,'-IBS','.github/check_dco.py','--self-test')
    run(PY,'-IBS','tools/preview-sample.py')
    pins()
    for name in names:
        if name.endswith('.md'):
            for link in re.findall(r'\]\(([^)]+)\)',(ROOT/name).read_text()):
                if not link.startswith(('#','https://','http://','mailto:')):
                    path=((ROOT/name).parent/link.split('#')[0]).resolve()
                    require(path.is_relative_to(ROOT) and path.exists(),'unresolved local link '+name+' '+link)
    print('SOULDEX Desktop',versions[0],len(reviewed),'reviewed source files.')


def build():
    os.environ.update(CARGO_NET_OFFLINE='true',CARGO_PROFILE_DEV_DEBUG='0',CARGO_PROFILE_TEST_DEBUG='0',
                      CARGO_BUILD_JOBS='1',UV_OFFLINE='1',SOULDEX_LOCAL_ONLY='1')
    run('npm','ci','--offline','--ignore-scripts','--no-audit','--no-fund',cwd=APP)
    run('npm','run','build',cwd=APP)
    for group in ['data','office']:
        run(ROOT/('tools/prepare-'+group))
    run('cargo','build','--offline','--locked','--workspace')
    run('cargo','test','--offline','--locked','--workspace','--lib')
    for d in [ROOT/'crates/workbench',NATIVE]:
        run('cargo','build','--offline','--locked',cwd=d)
    run('cargo','test','--offline','--locked','--lib',cwd=ROOT/'crates/workbench')
    info=run('cargo','test','--offline','--locked','--no-run','--message-format=json',cwd=NATIVE,capture=True)
    binaries=[e['executable'] for line in info.splitlines() if (e:=json.loads(line)).get('executable')
              and e.get('profile',{}).get('test') and e['target']['name']=='souldex-desktop']
    require(len(binaries)==1,'native test executable')
    binary=binaries[0]
    with TemporaryDirectory() as tmp:
        import shutil
        home=Path(tmp).resolve()
        env={'HOME':str(home),'CFFIXED_USER_HOME':str(home),'SOULDEX_STUDIO_NAMESPACE':'0102030405060708090a0b0c0d0e0f10'}
        # Use packaged path selection so even an ignored fixture cannot write to a checkout journal.
        shell=home/'Fixture.app/Contents/MacOS/SOULDEX'
        shell.parent.mkdir(mode=0o700,parents=True)
        shutil.copy2(binary,shell)
        binary=shell
        for test in ['studio::public_profile_smoke','studio::data::tests::grants_are_scoped_versioned_and_revocable',
                     'studio::data::tests::cancelled_or_replaced_source_does_not_issue_a_grant',
                     'studio::runtime_assets::tests::installed_resources_never_fall_back_to_the_checkout',
                     'runtime_layout::tests::moved_pair_shares_only_the_home_namespace_without_a_build_checkout',
                     'runtime_layout::tests::loose_development_keeps_existing_journal_and_refuses_unsafe_locations',
                     'runtime_layout::tests::packaged_journal_rejects_aliased_home_and_shared_or_linked_state']:
            result=run(binary,'--exact',test,'--include-ignored',capture=True,**env)
            require('1 passed' in result,test+' unavailable')
        bridge=run(binary,'soul::tests::','--skip','offline_replay',capture=True,**env)
        require('12 passed' in bridge,'missing product bridge contracts')
        print('Seven native profile, grant and layout checks and twelve Engine bridge tests passed.')
        env['SOULDEX_RECALL_TEST_BINARY']=binary
        names=['document-fields','identity-learning','cycle11-review','factual-reliability','source-scope','writing','recall-memory','soul-knowledge','runtime-discovery','data-rules','everyday-requests']
        # The fixture app has no data runtime and never falls back to the checkout.
        # Reader checks use the loose binary with this checkout's prepared packages.
        for data,args in [(binary,['tests/'+n+'.test.mjs' for n in names]),
                     (binaries[0],['--test-name-pattern=public reconciliation|reconciliation verifies|second moments do not|unavailable squared|squared profiling|live verified role recipes|discovers unfamiliar exact|verified full-row role','tests/data-key-discovery.test.mjs'])]:
            env['SOULDEX_DATA_TEST_BINARY']=data
            out=run('node','--test','--test-reporter=tap',*args,cwd=APP,capture=True,**env)
            print('\n'.join(out.splitlines()[-8:]))
            require('# skipped 0' in out and re.search(r'# pass [1-9]',out),'missing integration fixtures')
    print('Local integration checks passed. Native distribution has separate release gates.')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build',action='store_true')
    args=parser.parse_args()
    source()
    if args.build:
        build()
