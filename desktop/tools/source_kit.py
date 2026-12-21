"""Archive the exact reviewed Desktop Git index. Offline and source only."""
import gzip, hashlib, io, os, subprocess, sys, tarfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]


def git(*args, data=None):
    return subprocess.check_output(['git',*args],input=data,cwd=ROOT)


def build(path):
    if path.resolve().is_relative_to(ROOT):
        raise ValueError('Choose a new archive path outside this checkout.')
    if git('diff','--name-only') or git('ls-files','--others','--exclude-standard'):
        raise ValueError('Review unstaged and untracked paths first.')
    subprocess.run([sys.executable,'-IBS','tools/check-release.py'],cwd=ROOT,check=True,stdout=sys.stderr)
    expected=(ROOT/'releases/desktop-files.txt').read_text().splitlines()
    index=git('ls-files','--stage','-z')
    entries=[]
    for line in index.split(b'\0')[:-1]:
        head,name=line.decode('utf-8').split('\t',1)
        mode,oid,stage=head.split()
        p=ROOT/name
        if (mode not in ('100644','100755') or stage!='0' or not p.is_file() or p.resolve()!=p or
                '\\' in name or any(ord(ch)<32 for ch in name)):
            raise ValueError('Unreviewed entry '+name)
        entries.append((name,mode,oid))
    if not entries or sorted(name for name,_,_ in entries)!=expected:
        raise ValueError('Index differs from the reviewed source list.')
    stream=io.BytesIO(git('cat-file','--batch',data=''.join(k+'\n' for _,_,k in entries).encode()))
    with path.open('xb') as raw:
        try:
            with gzip.GzipFile(filename='',fileobj=raw,mode='wb',mtime=0) as gz,tarfile.open(fileobj=gz,mode='w|',format=tarfile.PAX_FORMAT) as tar:
                for name,mode,oid in entries:
                    key,kind,size=stream.readline().decode().split()
                    body=stream.read(int(size))
                    if (key!=oid or kind!='blob' or len(body)!=int(size) or stream.read(1)!=b'\n'
                            or body!=(ROOT/name).read_bytes()):
                        raise ValueError('Source mismatch '+name)
                    item=tarfile.TarInfo('souldex/'+name)
                    item.mode=int(mode[-3:],8)
                    item.size=len(body)
                    tar.addfile(item,io.BytesIO(body))
            if stream.read() or git('ls-files','--stage','-z')!=index:
                raise ValueError('The index changed during packaging.')
            raw.flush()
            os.fsync(raw.fileno())
        except BaseException:
            path.unlink(missing_ok=True)
            raise
    print(hashlib.sha256(path.read_bytes()).hexdigest(),path.name,len(entries),'Desktop source files')


if __name__=='__main__':
    build(Path(sys.argv[1]))
