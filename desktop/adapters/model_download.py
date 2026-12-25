"""One user-approved pack transfer. The source, size and hash are pinned.
Only the native confirmation path starts this process. No model, chat, audio,
selected path, ambient proxy settings, credentials or cookies are used.
"""
from contextlib import contextmanager
import hashlib
import http.client
import json
import os
import re
import signal
from pathlib import Path
import stat
import sys
import threading
import time
import types
from urllib.parse import urlsplit

SOURCE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'
# The Hub serves immutable blobs through separate CDN hosts.
# https://huggingface.co/docs/hub/main/models-downloading
HOSTS = frozenset(('huggingface.co','cas-bridge.xethub.hf.co','cas-bridge.xethub-eu.hf.co',
                   'us.aws.cdn.hf.co','us.gcp.cdn.hf.co','cdn-lfs-us-1.hf.co',
                   'cdn-lfs-eu-1.hf.co','cdn-lfs.hf.co'))
PART = '.whisper-small.download'
# The chat packs come from CHAT_PACKS in model_manager.py. Both are delivered by
# these two hosts, and a redirect to any other host ends the transfer.
CHAT_HOSTS = frozenset(('registry.ollama.ai','dd20bb891979d25aebc8bec07b2b3bbc.r2.cloudflarestorage.com'))
CHAT_MARKER = 'download-pack.json'
CHAT_MARKER_PART = '.download-pack.part'
CHAT_MANIFEST_PART = '.manifest.download'
MANIFEST_LIMIT = 65536


class TransferError(Exception):
    pass


class Cancelled(Exception):
    pass


@contextmanager
def request(url, start, hosts, accept=None):
    headers = {'Accept-Encoding':'identity'}
    if accept:
        headers['Accept'] = accept
    if start:
        headers['Range'] = f'bytes={start}-'
    for _ in range(4):
        parts = urlsplit(url)
        if (len(url)>16384 or parts.scheme!='https' or parts.netloc not in hosts
                or parts.fragment or not parts.path.startswith('/') or parts.path.startswith('//')
                or not url.isascii() or any(ord(c)<=32 or ord(c)==127 for c in url)):
            raise TransferError()
        connection = http.client.HTTPSConnection(parts.netloc, timeout=25)
        try:
            connection.request('GET', parts.path + ('?'+parts.query if parts.query else ''), headers=headers)
            r = connection.getresponse()
            if r.status in (301,302,303,307,308):
                url = r.getheader('Location','')
                continue
            yield r
            return
        finally:
            connection.close()
    raise TransferError()


@contextmanager
def response(start):
    with request(SOURCE,start,HOSTS) as r:
        yield r


@contextmanager
def chat_response(pack, blob, start=0):
    if blob is None:
        url = pack.source+'manifests/'+pack.manifest.name
        accept = 'application/vnd.docker.distribution.manifest.v2+json'
    else:
        if not re.fullmatch(r'[a-f0-9]{64}',blob):
            raise TransferError()
        url = pack.source+'blobs/sha256:'+blob
        accept = None
    with request(url,start,CHAT_HOSTS,accept) as r:
        yield r


def receive(m, file, start, checksum, folder, total, open_response, spare=0):
    if start == total:
        return checksum
    with open_response(start) as r:
        if r.status == 200:
            if r.getheader('Content-Range') is not None:
                raise TransferError()
            offset = 0
        elif r.status == 206 and start and r.getheader('Content-Range') == f'bytes {start}-{total-1}/{total}':
            offset = start
        else:
            raise TransferError()
        if (r.getheader('Content-Encoding','identity')!='identity' or
                r.getheader('Content-Length') not in (None,str(total-offset))):
            raise TransferError()
        if start and not offset:
            # Some servers return the whole file for a range request.
            # Never append a second copy or unverified overlapping bytes.
            file.seek(0)
            file.truncate()
            checksum = hashlib.sha256()
        while offset < total:
            block = r.read(min(m.MIB,total-offset))
            if not block or len(block)>total-offset:
                raise TransferError()
            m.capacity(folder,total-offset+spare)
            file.write(block)
            checksum.update(block)
            offset += len(block)
        if r.read(1):
            raise TransferError()
    return checksum


def install_file(m, folder, name, part_name, total, sha, open_response, spare=0, before_publish=None):
    m.private(folder,folder=True)
    dest, part = folder/name, folder/part_name
    if os.path.lexists(dest):
        # Recover a crash between publishing and unlinking the staging name.
        d = dest.lstat()
        if (stat.S_ISREG(d.st_mode) and d.st_nlink==2 and d.st_uid==os.getuid()
                and os.path.lexists(part) and os.path.samestat(d,part.lstat())):
            m.hash_checked(dest,sha,total)
            part.unlink()
        m.private(dest)
        m.hash_checked(dest,sha,total)
        return 0
    if os.path.lexists(part):
        m.private(part)
    fd = os.open(folder,os.O_RDONLY|os.O_DIRECTORY|m.NO_LINKS)
    try:
        flags = os.O_RDWR|os.O_CREAT|os.O_NONBLOCK|m.NO_LINKS
        with os.fdopen(os.open(part_name,flags,0o600,dir_fd=fd),'r+b',buffering=0) as file:
            info = os.fstat(file.fileno())
            m.check(os.path.samestat(info,m.private(part)) and info.st_size<=total)
            m.capacity(fd,total-info.st_size+spare)
            checksum = hashlib.sha256()
            while chunk:=file.read(m.MIB):
                checksum.update(chunk)
            m.check(file.tell()==info.st_size)
            checksum = receive(m,file,info.st_size,checksum,fd,total,open_response,spare)
            os.fsync(file.fileno())
            m.check(os.path.samestat(info,m.private(part)) and os.path.samestat(folder.stat(),os.fstat(fd)))
            if checksum.hexdigest()!=sha or os.fstat(file.fileno()).st_size!=total:
                os.unlink(part_name,dir_fd=fd)
                raise m.Problem('integrity')
        m.hash_checked(part,sha,total)
        if before_publish:
            before_publish()
        os.link(part_name,name,src_dir_fd=fd,dst_dir_fd=fd,follow_symlinks=False)
        os.unlink(part_name,dir_fd=fd)
        os.fsync(fd)
        m.private(dest)
        return total-info.st_size
    finally:
        os.close(fd)



def install(m, folder):
    m.private(m.directory(folder),folder=True)
    def local():
        m.check(not os.path.lexists(folder/m.GRANT),'external')
    local()
    return install_file(m,folder,m.VOICE,PART,m.VOICE_BYTES,m.VOICE_SHA,response,before_publish=local)


def chat_pin(m, adapter, name):
    """The one way from a name to a pack. Unknown names end here, before any file or address is used."""
    pack = m.CHAT_PACKS.get(name) if isinstance(name,str) else None
    m.check(pack is not None and adapter.PINS.get(name)==pack.sha and m.PACK_BYTES.get(name)==pack.bytes,'not_approved')
    return pack


def marker_bytes(pack):
    return json.dumps({'name':pack.name,'sha256':pack.sha,'bytes':pack.bytes},sort_keys=True).encode()


def small_file(m,path,limit,private=True):
    if private:
        m.private(path)
    with m.safe_file(path) as stream:
        raw=stream.read(limit+1)
    m.check(0<len(raw)<=limit)
    return raw


def write_small(m,path,raw):
    fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|m.NO_LINKS)
    try:
        with os.fdopen(os.open(path.name,os.O_WRONLY|os.O_EXCL|os.O_CREAT|m.NO_LINKS,
                               0o600,dir_fd=fd),'wb') as out:
            out.write(raw)
            out.flush()
            os.fsync(out.fileno())
        os.fsync(fd)
    finally:
        os.close(fd)


def publish_small(m,part,target):
    m.check(part.parent==target.parent,'storage')
    before=m.private(part)
    fd=os.open(target.parent,os.O_RDONLY|os.O_DIRECTORY|m.NO_LINKS)
    try:
        m.check(os.path.samestat(os.fstat(fd),target.parent.stat()) and
                os.path.samestat(before,os.stat(part.name,dir_fd=fd,follow_symlinks=False)))
        os.link(part.name,target.name,src_dir_fd=fd,dst_dir_fd=fd,follow_symlinks=False)
        os.unlink(part.name,dir_fd=fd)
        os.fsync(fd)
    finally:
        os.close(fd)
    m.private(target)


def owned_stage(m,pack,folder,create=False):
    m.check(folder.name==pack.folder,'storage')
    if create:
        m.directory(folder)
    m.private(folder,folder=True)
    marker,part=folder/CHAT_MARKER,folder/CHAT_MARKER_PART
    expected=marker_bytes(pack)
    if os.path.lexists(marker):
        info=marker.lstat()
        if os.path.lexists(part):
            # Recover an interruption between the atomic no-replace link
            # and removal of its private temporary name.
            m.check(stat.S_ISREG(info.st_mode) and info.st_nlink==2 and info.st_uid==os.getuid()
                    and not info.st_mode&0o077 and os.path.samestat(info,part.lstat())
                    and small_file(m,marker,1024,private=False)==expected,'storage')
            part.unlink()
        m.check(small_file(m,marker,1024)==expected,'storage')
        return
    m.check(create and all(p.name==CHAT_MARKER_PART for p in folder.iterdir()),'storage')
    if os.path.lexists(part):
        info=m.private(part)
        m.check(info.st_size<=len(expected),'storage')
        raw=small_file(m,part,1024) if info.st_size else b''
        # Only an interrupted prefix of our own marker is recoverable.
        # Never remove a different record or an unrelated staging file.
        m.check(expected.startswith(raw),'storage')
        if raw!=expected:
            part.unlink()
    if not os.path.lexists(part):
        write_small(m,part,expected)
    m.check(small_file(m,part,1024)==expected,'storage')
    publish_small(m,part,marker)


def stage_directory(m,folder,relative,create):
    for part in relative.parts:
        folder=folder/part
        if create:
            m.directory(folder)
        m.private(folder,folder=True)
    return folder


def manifest_files(m, adapter, pack, raw):
    m.check(len(raw)<=MANIFEST_LIMIT and hashlib.sha256(raw).hexdigest()==pack.sha)
    try:
        doc=json.loads(raw)
        layers=doc['layers']
        config=doc['config']
        m.check(doc['schemaVersion']==2 and isinstance(layers,list) and 1<=len(layers)<=32
                and isinstance(config,dict) and 0<config['size']<=262144)
        m.check(doc.get('runner','llamacpp')=='llamacpp'
                and not any(doc.get(k) for k in ('remote_host','remote_model','remote','cloud')))
        files=[]
        weights=0
        for i,item in enumerate([config,*layers]):
            digest,size=item['digest'],item['size']
            m.check(type(size) is int and 0<=size<=pack.bytes and
                    isinstance(digest,str) and re.fullmatch(r'sha256:[a-f0-9]{64}',digest))
            if i:
                media=item['mediaType']
                m.check(isinstance(media,str) and media.startswith(adapter.MEDIA))
                kind=media.removeprefix(adapter.MEDIA)
                m.check(kind in ('model','projector','draft','license','template','params'))
                weights+=kind=='model'
                if kind in ('template','params'):
                    m.check(size<=262144)
            files.append((digest[7:],size))
        m.check(weights==1 and len({sha for sha,_ in files})==len(files)
                and len(raw)+sum(size for _,size in files)==pack.bytes)
        return files
    except (AttributeError,KeyError,TypeError,ValueError) as error:
        raise m.Problem('integrity') from error


def manifest(m,adapter,pack,folder,network):
    parent=stage_directory(m,folder,pack.manifest.parent,network)
    target,part=parent/pack.manifest.name,parent/CHAT_MANIFEST_PART
    if os.path.lexists(target):
        info=target.lstat()
        # A crash after publishing a verified manifest may leave both names.
        if (info.st_nlink==2 and os.path.lexists(part) and os.path.samestat(info,part.lstat())):
            raw=small_file(m,target,MANIFEST_LIMIT,private=False)
            manifest_files(m,adapter,pack,raw)
            part.unlink()
        raw=small_file(m,target,MANIFEST_LIMIT)
        return raw,manifest_files(m,adapter,pack,raw)
    m.check(network)
    raw=None
    if os.path.lexists(part):
        info=m.private(part)
        m.check(info.st_size<=MANIFEST_LIMIT)
        if info.st_size:
            candidate=small_file(m,part,MANIFEST_LIMIT)
            if hashlib.sha256(candidate).hexdigest()==pack.sha:
                raw=candidate
        if raw is None:
            part.unlink()
    if raw is None:
        m.capacity(folder,MANIFEST_LIMIT)
        with chat_response(pack,None) as reply:
            if (reply.status!=200 or reply.getheader('Content-Range') is not None
                    or reply.getheader('Content-Encoding','identity')!='identity'):
                raise TransferError()
            length=reply.getheader('Content-Length')
            if length is not None and (not length.isdecimal() or not 0<int(length)<=MANIFEST_LIMIT):
                raise TransferError()
            raw=reply.read(MANIFEST_LIMIT+1)
            if len(raw)>MANIFEST_LIMIT or length is not None and len(raw)!=int(length):
                raise TransferError()
        files=manifest_files(m,adapter,pack,raw)
        write_small(m,part,raw)
    else:
        files=manifest_files(m,adapter,pack,raw)
    m.hash_checked(part,pack.sha,len(raw))
    publish_small(m,part,target)
    return raw,files


def destination_parent(m,path):
    while not os.path.lexists(path):
        path=path.parent
    m.check(path.is_dir() and path.resolve(strict=True)==path,'storage')
    return path


def destination_root(m,adapter,pack):
    # The existing importer rejects linked destination directories. Check
    # those paths before any transfer rather than downloading a pack that
    # could never be published there.
    root=destination_parent(m,adapter.STORE)
    destination_parent(m,adapter.STORE/'blobs')
    destination_parent(m,adapter.STORE/pack.manifest.parent)
    return root


def already_installed(m,adapter,pack):
    target=adapter.STORE/pack.manifest
    if not os.path.lexists(target):
        return False
    raw=small_file(m,target,MANIFEST_LIMIT,private=False)
    m.check(hashlib.sha256(raw).hexdigest()==pack.sha,'exists')
    return True


def blob_paths(folder,sha):
    name='sha256-'+sha
    return folder/name,folder/('.'+name+'.download')


def stage_needed(m,folder,sha,size):
    target,part=blob_paths(folder,sha)
    if os.path.lexists(target):
        info=target.lstat()
        m.check(stat.S_ISREG(info.st_mode) and info.st_size==size)
        if os.path.lexists(part):
            m.check(os.path.samestat(info,part.lstat()) and info.st_nlink==2)
        else:
            m.private(target)
        return 0
    if os.path.lexists(part):
        info=m.private(part)
        m.check(info.st_size<=size)
        return size-info.st_size
    return size


def installation_needed(m,adapter,raw,files):
    needed=len(raw)
    for sha,size in files:
        target=adapter.STORE/'blobs'/('sha256-'+sha)
        if os.path.lexists(target):
            m.hash_checked(target,sha,size)
        else:
            needed+=size
    return needed


def download_chat(m,adapter,pack,folder):
    m.check(adapter.unprompted(pack.name,adapter.Hardware.current().memory),'memory')
    dest=destination_root(m,adapter,pack)
    # A previously finished install can be checked offline in phase two.
    # A different manifest at this exact tag is never replaced.
    if already_installed(m,adapter,pack):
        return
    m.capacity(folder.parent,0)
    m.capacity(dest,0)
    owned_stage(m,pack,folder,create=True)
    blobs=stage_directory(m,folder,Path('blobs'),True)
    raw,files=manifest(m,adapter,pack,folder,True)
    missing=installation_needed(m,adapter,raw,files)
    stage=[stage_needed(m,blobs,sha,size) for sha,size in files]
    remaining=sum(stage)
    same_volume=dest.stat().st_dev==folder.stat().st_dev
    # On one APFS volume the library gets clones of the checked files.
    install_space=missing if same_volume and not m.shares_blocks(folder,dest) else 0
    m.capacity(folder,remaining+install_space)
    if not same_volume:
        m.capacity(dest,missing)
    for (sha,size),needed in zip(files,stage):
        target,part=blob_paths(blobs,sha)
        remaining-=needed
        install_file(m,blobs,target.name,part.name,size,sha,
                     lambda start:chat_response(pack,sha,start),remaining+install_space)
    # The offline import phase independently validates the complete pack.
    owned_stage(m,pack,folder)


def clean_stage(m,pack,folder,files):
    # Remove only known artifacts of this exact marked private download.
    # Unexpected entries are never removed, even in the staging directory.
    owned_stage(m,pack,folder)
    blobs=stage_directory(m,folder,Path('blobs'),False)
    parent=stage_directory(m,folder,pack.manifest.parent,False)
    paths=[parent/pack.manifest.name,parent/CHAT_MANIFEST_PART]
    for sha,_ in files:
        paths.extend(blob_paths(blobs,sha))
    for path in paths:
        if os.path.lexists(path):
            m.private(path)
            path.unlink()
    blobs.rmdir()
    while parent!=folder:
        parent.rmdir()
        parent=parent.parent
    if all(path.name==CHAT_MARKER for path in folder.iterdir()):
        (folder/CHAT_MARKER).unlink()
        folder.rmdir()


def discard_chat(m,pack,folder):
    # The person gives up a stopped download. This removes the names that a
    # download creates in its own marked folder, and never touches the library.
    if not os.path.lexists(folder):
        return
    owned_stage(m,pack,folder)
    blobs=stage_directory(m,folder,Path('blobs'),True)
    stage_directory(m,folder,pack.manifest.parent,True)
    arrived={found[1] or found[2] for path in blobs.iterdir() if (found:=m.STAGED.fullmatch(path.name))}
    for sha in arrived:
        target,part=blob_paths(blobs,sha)
        if os.path.lexists(target) and os.path.lexists(part):
            # The transfer ended between the link and the removal of the first name.
            m.check(os.path.samestat(target.lstat(),part.lstat()),'storage')
            part.unlink()
    try:
        clean_stage(m,pack,folder,[(sha,None) for sha in arrived])
    except OSError as error:
        # Something that no download put there. It stays.
        raise m.Problem('storage') from error


def import_chat(m,adapter,pack,folder):
    # No connection is ever made by this phase. It runs behind the same
    # native analysis reservation as an ordinary local pack import.
    if already_installed(m,adapter,pack):
        result=m.chat_pack(adapter,pack.name)
        if not os.path.lexists(folder):
            return result
        try:
            owned_stage(m,pack,folder)
            _,files=manifest(m,adapter,pack,folder,False)
            clean_stage(m,pack,folder,files)
        except (OSError,m.Problem):
            pass
        return result
    owned_stage(m,pack,folder)
    _,files=manifest(m,adapter,pack,folder,False)
    share=m.shares_blocks(folder,destination_root(m,adapter,pack))
    result=m.chat_pack(adapter,pack.name,folder,share)
    try:
        clean_stage(m,pack,folder,files)
    except (OSError,m.Problem):
        # The published pack has already been fully checked; a leftover
        # staging directory cannot invalidate it or authorize deletion.
        pass
    return result


def terminate(_signum,_frame):
    raise Cancelled()


def watch_parent(parent):
    # A hard exit of the native owner must not leave an anonymous network
    # transfer running. First interrupt this worker's own main thread so
    # its staging/import finally blocks can run; bound that grace period.
    if type(parent) is not int or parent<=1 or os.getppid()!=parent:
        raise Cancelled()

    def watch():
        while os.getppid()==parent:
            time.sleep(0.5)
        os.kill(os.getpid(),signal.SIGTERM)
        time.sleep(2)
        os._exit(1)

    threading.Thread(target=watch,daemon=True).start()


if __name__=='__main__':
    os.umask(0o077)
    payload=json.loads(sys.stdin.buffer.read(256*1024))
    manager=types.ModuleType('manager')
    exec(compile(payload['manager'],'<manager>','exec'),manager.__dict__)
    try:
        signal.signal(signal.SIGTERM,terminate)
        watch_parent(payload.get('parent'))
        folder=Path(payload['folder'])
        phase=payload.get('phase','speech')
        if phase=='speech':
            copied=install(manager,folder)
            result=dict(bytes=copied,sha256=manager.VOICE_SHA)
        elif phase in ('download_chat','import_chat','discard_chat'):
            adapter=types.ModuleType('local_adapter')
            sys.modules[adapter.__name__]=adapter
            exec(compile(payload['adapter'],'<adapter>','exec'),adapter.__dict__)
            pack=chat_pin(manager,adapter,payload.get('pack'))
            if phase=='download_chat':
                download_chat(manager,adapter,pack,folder)
                result=dict(ready=True,sha256=pack.sha)
            elif phase=='discard_chat':
                discard_chat(manager,pack,folder)
                result=dict(bytes=0,sha256=pack.sha)
            else:
                result=import_chat(manager,adapter,pack,folder)
        else:
            raise TransferError()
    except Cancelled:
        result=dict(cancelled=True)
    except manager.Problem as error:
        result=dict(error=str(error))
    except (OSError,ValueError,KeyError,TypeError,http.client.HTTPException,TransferError):
        result=dict(error='transfer')
    print(json.dumps(result))
