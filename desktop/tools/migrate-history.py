#!/usr/bin/env python3
"""Import explicitly selected conversation text into a new, isolated profile."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import tempfile


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def migrate(source, home, namespace):
    check(re.fullmatch('[0-9a-f]{32}', namespace), 'invalid namespace')
    source = source.absolute()
    check(source == source.resolve() and source.name == 'conversations.sqlite' and source.is_file(),
          'select the original regular conversations.sqlite file')
    before = source.stat()
    check(before.st_uid==os.geteuid() and before.st_nlink==1, 'unexpected source owner or link')
    for suffix in ('-journal','-wal','-shm'):
        check(not os.path.lexists(str(source)+suffix), 'close and checkpoint the original journal first')
    root = home.resolve(strict=True)/'.souldex'
    root.mkdir(mode=0o700,exist_ok=True)
    check(root==root.resolve() and root.is_dir() and root.stat().st_uid==os.geteuid()
          and not root.stat().st_mode & 0o077, 'unsafe profile root')
    target = root/('Studio-'+namespace)
    check(not os.path.lexists(target), 'choose a new namespace, existing profiles are never merged')
    with tempfile.TemporaryDirectory(dir=root) as scratch:
        tmp = Path(scratch)/source.name
        with contextlib.closing(sqlite3.connect(source.as_uri()+'?mode=ro&immutable=1',uri=True)) as old, \
             contextlib.closing(sqlite3.connect(tmp)) as new:
            old.execute('PRAGMA trusted_schema=OFF')
            check(old.execute("SELECT type FROM sqlite_schema WHERE name='conversations'").fetchone()==('table',),
                  'missing conversation table')
            new.execute('CREATE TABLE conversations(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,data TEXT NOT NULL)')
            count = total = 0
            for cid,raw in old.execute('SELECT id,data FROM conversations ORDER BY rowid'):
                item=json.loads(raw)
                check(re.fullmatch('[a-f0-9]{32}',cid) and item.get('id')==cid and
                      isinstance(item.get('title'),str) and isinstance(item.get('messages'),list),
                      'invalid historical conversation')
                messages=[]
                for m in item['messages']:
                    check(m.get('role') in ('user','assistant') and isinstance(m.get('content'),str),
                          'invalid historical message')
                    messages.append(dict(id=secrets.token_hex(16),role=m['role'],content=m['content'],
                                         state='done',localOnly=True))
                updated=item.get('updated',0)
                clean=dict(id=cid,title=item['title'],updated=updated if type(updated) is int else 0,
                           policy='off',messages=messages,versions=[])
                body=json.dumps(clean,ensure_ascii=False)
                size=len(body.encode())
                total+=size
                check(size<=96*1024**2 and total<=192*1024**2,'journal exceeds application limits')
                new.execute('INSERT INTO conversations VALUES(?,1,?)',(cid,body))
                count+=1
            new.commit()
            check(new.execute('PRAGMA integrity_check').fetchall()==[('ok',)],'integrity failed')
        now=source.stat()
        check((before.st_ino,before.st_size,before.st_mtime_ns)==(now.st_ino,now.st_size,now.st_mtime_ns),
              'original journal changed during import')
        tmp.chmod(0o600)
        target.mkdir(mode=0o700)
        tmp.rename(target/tmp.name)
        return count


def test():
    with tempfile.TemporaryDirectory() as tmp:
        home=Path(tmp).resolve()
        original=home/'conversations.sqlite'
        cid='a'*32
        item=dict(id=cid,title='Fixture',datasets=['private-grant'],versions=['stale-version'],
                  messages=[dict(role='user',content='hello',attachments=['stale-file'])])
        with contextlib.closing(sqlite3.connect(original)) as db:
            db.execute('CREATE TABLE conversations(id TEXT,data TEXT)')
            db.execute('INSERT INTO conversations VALUES(?,?)',(cid,json.dumps(item)))
            db.commit()
        before=hashlib.sha256(original.read_bytes()).digest()
        ns='c'*32
        check(migrate(original,home,ns)==1,'missing transcript')
        with contextlib.closing(sqlite3.connect(home/'.souldex'/('Studio-'+ns)/original.name)) as db:
            body=db.execute('SELECT data FROM conversations').fetchone()[0]
            check('hello' in body and 'private-grant' not in body and 'stale-' not in body,'bad projection')
        try:
            migrate(original,home,ns)
        except ValueError:
            pass
        else:
            raise ValueError('duplicate import')
        check(before==hashlib.sha256(original.read_bytes()).digest(),'original changed')
        print('Checked a fresh profile, preserved text, stripped grants and rejected overwrite.')


if __name__=='__main__':
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test',action='store_true')
    p.add_argument('--source',type=Path)
    p.add_argument('--namespace',default=secrets.token_hex(16))
    a=p.parse_args()
    if a.self_test:
        test()
    elif a.source:
        count=migrate(a.source,Path.home(),a.namespace)
        print('Imported',count,'conversation texts. Set SOULDEX_STUDIO_NAMESPACE='+a.namespace+' to open.')
    else:
        p.error('pass --source PATH or --self-test')
