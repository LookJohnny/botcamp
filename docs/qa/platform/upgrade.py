"""Local-only prelaunch: Linux bash, stock archives, synthetic fixture, no Runner."""
import argparse
import posixpath
import os,shutil,subprocess,tempfile,json,time,hashlib,uuid,base64,http.client,re,select
from pathlib import Path
from datetime import datetime,timezone
from contextlib import contextmanager
from payload import candidate, checked_file, check_documentation, require, source_inputs, verify, LEGACY

require(__debug__, "Python assertions are required for this exercise")
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory',type=Path)
source=parser.add_mutually_exclusive_group()
source.add_argument('--fresh',action='store_true')
source.add_argument('--from-version',choices=LEGACY,default='1.7.0')
parser.add_argument('--legacy-dir',type=Path,default=Path('out/v55-pilot'))
args=parser.parse_args()
repo=Path.cwd()
node=Path(shutil.which('node')).resolve()
version=candidate()
legacy=args.legacy_dir.resolve()
old=args.from_version
current=args.directory.resolve()
installer=current/'install-cloud-or-cli.sh'
portable=verify(current,version)
commit=os.environ.get('BOTCAMP_SOURCE_COMMIT') or subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip()
require(re.fullmatch('[a-f0-9]{40}',commit), 'Expected full BOTCAMP_SOURCE_COMMIT')
if not args.fresh:
    checked_file(legacy,'BotCamp-'+old+'-portable.tar.gz',LEGACY[old])
start=time.time()
def log(*args):print('DIAGNOSTIC' if os.environ.get('BOTCAMP_QA_DIAGNOSTIC')=='1' else 'CHECK','t+%.2fs'%(time.time()-start),*args,flush=True)
def command(args,code=0,extra=None):
    out=subprocess.run(list(map(str,args)),stdout=subprocess.PIPE,stderr=subprocess.PIPE,env={**env,**(extra or {})},timeout=100,cwd=home)
    if out.returncode!=code:
        log('unexpected exit',out.returncode,'expected',code,'action',str(args[1]) if args[0]=='/bin/bash' and len(args)>1 else 'node')
        if args[1]==installer:log(out.stderr.decode()[:240].replace(str(home),'[qa]'))
        raise AssertionError('nonzero exit mismatch')
    return out
def install(version,src,fail=False):
    archive=src/('BotCamp-'+version+'-portable.tar.gz')
    expected=(src/'SHA256SUMS.txt').read_text()
    digest=hashlib.sha256(archive.read_bytes()).hexdigest()
    assert [line for line in expected.splitlines() if line.split()[-1:] == [archive.name]] == [digest+'  '+archive.name]
    log('SHA256',archive.name,digest)
    sums=src/'SHA256SUMS.txt'
    if fail:
        sums=home/'invalid-SHA256SUMS.txt'
        sums.write_text('0'*64+'  '+archive.name+'\n')
    run=command(['/bin/bash',installer,'--mode','cli','--version',version,'--tarball',archive,'--checksums',sums,'--install-dir',app,'--bin-dir',bindir],1 if fail else 0)
    if fail:
        assert b'SHA-256 mismatch' in run.stderr; log('Corrupt checksum rejected before switching release')
        return
    assert command([cli,'--version']).stdout.strip()==('BotCamp '+version+' portable').encode()
    assert b'Usage:' in command([cli,'--help']).stdout and command([cli]).stdout==command([cli,'--help']).stdout
    assert app.is_symlink() and cli.is_symlink() and cli.resolve()==(app/'bin/botcamp').resolve()
    log('PASS install',version,'SHA-256 checked, symlink chain, --version, --help and no args in Chinese/space paths')
@contextmanager
def server(mode='new'):
    global base,port
    data=app/'.botcamp-data'
    data.mkdir(exist_ok=True)
    db=data/'platform.sqlite'
    if mode=='restored':
        db=home/'restore'/'botcamp.sqlite'
        args=['/bin/bash',cli,'server','--host','127.0.0.1','--port','0']
        options={'BOTCAMP_PLATFORM_DB_PATH':str(db)}
    else:
        args=['/bin/bash',cli,'server','--host','127.0.0.1','--port','0','--data-dir',data]
        options={}
    p=subprocess.Popen(args,env={**env,**options},cwd=home,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    entered=False
    try:
        deadline=time.time()+25
        while time.time()<deadline:
            if not select.select([p.stdout],[],[],2)[0]:continue
            line=p.stdout.readline()
            if not line:break
            if b'botcamp_api_started' in line:
                state=json.loads(line)
                base=state['url'];assert re.fullmatch('http://127[.]0[.]0[.]1:[1-9][0-9]+',base)
                port=int(base.split(':')[-1]);assert db.is_file()
                assert Path(state['platform_db_path']).resolve()==db.resolve()
                assert state.get('demo_seeded')==False
                entered=True
                break
        if not entered:
            if p.poll() is not None:
                error=p.stderr.read()
                log('Startup failed',mode,'listen EPERM 127.0.0.1' if b'listen EPERM' in error else 'other error')
            raise RuntimeError('server not ready')
        assert req('/readyz')['ready'] and req('/healthz')['db_ok']
        assert b'id="root"' in req('/',raw=True)
        log('PASS',mode,'loopback',port,'/healthz /readyz /')
        yield
    finally:
        if p.poll() is None:p.terminate()
        try:p.wait(timeout=8)
        except subprocess.TimeoutExpired:p.kill();p.wait()
        if entered:
            assert p.returncode==0,p.returncode
            log('PASS',mode,'SIGTERM → exit 0')
def req(path, token=None, body=None, code=200, raw=False):
    c=http.client.HTTPConnection('127.0.0.1',port,timeout=8)
    try:
        headers={'Content-Type':'application/json'}
        if token:headers['Authorization']='Bearer '+token
        c.request('POST' if body is not None else 'GET',path,json.dumps(body).encode() if body is not None else None,headers)
        r=c.getresponse();text=r.read()
        assert r.status==code,(path.split('/')[3:4],r.status,code)
        return text if raw else json.loads(text)
    finally:c.close()
def collab(args,token,code=0):
    result=command(['/bin/bash',cli,'collab',*args],code,{'BOTCAMP_SESSION_TOKEN':token} if token else {})
    x=json.loads(result.stdout)
    assert x['ok']==(code==0)
    return x.get('data') if code==0 else x['error']
with tempfile.TemporaryDirectory(prefix='botcamp-upgrade-',dir=None) as root:
    home=Path(root)/'临时 HOME'
    home.mkdir()
    bindir=home/'命令 行';app=home/'应用 文件';cli=bindir/'botcamp'
    env={'PATH':str(node.parent)+':/usr/bin:/bin:/usr/sbin:/sbin','HOME':str(home),'CFFIXED_USER_HOME':str(home),'TMPDIR':str(home),'LANG':'C.UTF-8'}
    log('UTC',datetime.now(timezone.utc).isoformat(),'synthetic local account, no shared profiles')
    creds={'handle':'pilot_release_test','password':uuid.uuid4().hex}
    blob=(f'模拟数据 V55 {old}\n'*32).encode();digest=hashlib.sha256(blob).hexdigest()

    def offline_account(db):
        c=command([node,'--input-type=module','-e','''
import {pathToFileURL} from "node:url";
import {randomUUID} from "node:crypto";
const {BotCampApiGateway}=await import(pathToFileURL(process.argv[1]).href);
const gw=new BotCampApiGateway({platformDbPath:process.argv[2],autoSeedPlatform:false});
try{
const human=gw.platformStore.registerHumanAccount({handle:"pilot_shelf",display_name:"Shelf QA",password:randomUUID()});
const peer=gw.platformStore.registerHumanAccount({handle:"pilot_peer",display_name:"Shelf B",password:randomUUID()});
console.log(JSON.stringify([human.session_token,peer.session_token]));
} finally {gw.close();}
''',app/'services/api/dist/index.js',db])
        return json.loads(c.stdout)
    def shelf(db,user,file,change=None,code=0):
        args=['shelf','--db-path',db,'--shelf-file',file]
        if change:args+=['--json',json.dumps(change,ensure_ascii=False)]
        return collab(args,user,code)
    def saved(db,user,file,reason):
        shelf(db,user,file,{'kind':'enable','value':True})
        shelf(db,user,file,{'kind':'note','peerKey':'synthetic-peer','alias':'伙伴','reason':reason})
        assert shelf(db,user,file)['notes'][0]['reason']==reason
    def check_external():
        assert shelf(db,user,oldname)['notes'][0]['reason']==f'{old} relative'
        assert shelf(db,user,absolute)['notes'][0]['reason']==f'{old} absolute'
        assert shelf(db,other,oldname,code=1)['http_status']==403
        assert relative_note.read_bytes()==old_bytes
        assert absolute.read_bytes()==absolute_bytes
        assert (relative_note.stat().st_mode&0o777)==0o600
        log(f'PASS legacy {old} relative returned 1 note, absolute 1, original bytes retained and unrelated account rejected 403')
    def verify_archive():
        import tarfile
        with tarfile.open(portable,'r:gz') as tar:
            members=tar.getmembers()
            assert all(not Path(m.name).name.startswith('._') for m in members)
            base=f'BotCamp-{version}-portable/'
            lookup={m.name[len(base):]:m for m in members if m.isfile() and m.name.startswith(base)}
            names={m.name[len(base):] for m in members if m.name.startswith(base)}
            prefix=f'https://github.com/LookJohnny/botcamp/blob/{commit}/'
            inputs=set()
            for f in ['README.md','README.zh-CN.md','deploy/README.md','scripts/install-cloud-or-cli.sh','deploy/docker-compose.saas.yml','deploy/docker-compose.private.yml','deploy/docker-compose.cloud.yml','deploy/Caddyfile','deploy/docker-compose.region.yml','deploy/REGIONS.md','deploy/backup-region.sh','Dockerfile','.dockerignore','VERSION','bin/botcamp']:
                assert lookup[f].size>0
                if f.endswith('.md') or f in ['VERSION','bin/botcamp','.dockerignore']:
                    continue
                source=f if f!='Dockerfile' else 'deploy/Dockerfile.portable'
                inputs.add(source)
                assert (repo/source).read_bytes()==tar.extractfile(lookup[f]).read(),f
            assert tar.extractfile(lookup['VERSION']).read().strip()==version.encode()
            assert tar.extractfile(lookup['deploy/README.md']).read().find(b'--verify-backup-dir')>0
            # Check links in the actual archive, where a source checkout can no
            # longer supply missing local targets. Do not fetch external URLs.
            local=pinned=0
            for name,member in lookup.items():
                if not name.endswith('.md') or not (name.startswith(('docs/', 'deploy/')) or '/' not in name):
                    continue
                data=tar.extractfile(member).read()
                assert (repo/name).resolve().is_relative_to(repo), name
                check_documentation(name,(repo/name).read_bytes(),data,names,prefix)
                inputs.add(name)
                for link in re.findall(r'\]\(([^\s)]+)\)',data.decode()):
                    target=re.split(r'[?#]',link,1)[0]
                    if target.startswith(prefix):
                        path=target[len(prefix):]
                        assert (repo/path).resolve().is_relative_to(repo) and (repo/path).exists(), (name,link)
                        inputs.add(path)
                        pinned+=1
                    elif target and not re.match(r'[a-zA-Z][\w+.-]*:',target):
                        assert posixpath.normpath(posixpath.join(posixpath.dirname(name),target)) in names, (name,link)
                        local+=1
            log('PASS metadata and version, AppleDouble 0, 4 Compose stacks, Dockerfile for precompiled bundle, installer and deployment docs match source, documentation URLs pinned to source',len(members),'members')
            log('PASS archive documentation',local,'local targets and',pinned,'source references verified offline')
            # WSL has no Git checkout. Stage just the source files needed to
            # repeat the identical byte and link checks in that filesystem.
            if args.fresh and (output:=os.environ.get('BOTCAMP_QA_WSL_INPUTS')):
                tracked=subprocess.check_output(['git','ls-tree','-rz','--full-tree','--name-only',commit])
                Path(output).write_bytes(source_inputs(repo,inputs,set(tracked.decode().split('\0'))))
    assert installer.read_bytes()==(repo/'scripts/install-cloud-or-cli.sh').read_bytes()
    verify_archive()
    if args.fresh:
        install(version,current)
        with server('fresh'):
            assert req('/v1/platform/collaboration',code=401)['error']['http_status']==401
            info=json.loads(command([cli,'collab','--help']).stdout)['data']
            assert any('$HOME/.botcamp-data/my-notes.json' in x for x in info['examples'])
            log('PASS clean first launch, signed-out collaboration denied, collab help points to durable directory')
        cloud=home/'模拟 cloud'
        command(['/bin/bash',app/'scripts/install-cloud-or-cli.sh','--mode','cloud','--dry-run','--dir',cloud])
        candidate=(cloud/'docker-compose.cloud.yml').read_text()
        assert str(app) in candidate or str(app.resolve()) in candidate
        assert (app/'Dockerfile').exists() and (cloud/'Caddyfile').exists()
        log('PASS dry-run from packaged installer points Docker build at bundled Dockerfile, did not launch Docker')
    else:
        install(old,legacy)
        oldname='notes.json'
        # 1.7.3 moved relative notes to the caller's directory.
        relative_note=(app if old=='1.7.0' else home)/oldname
        unused_note=(home if old=='1.7.0' else app)/oldname
        absolute=home/'outside per account.json'
        db=home/'external.sqlite'
        user,other=offline_account(db)
        saved(db,user,oldname,f'{old} relative')
        saved(db,user,absolute,f'{old} absolute')
        assert relative_note.is_file() and not unused_note.exists()
        old_bytes=relative_note.read_bytes()
        absolute_bytes=absolute.read_bytes()
        log(f'PASS {old} precondition, relative and absolute notes in expected locations')
        with server('old'):
            reg=req('/v1/platform/auth/register',body={**creds,'display_name':'升级测试'},code=201)
            token=reg['session_token']
            saved_id=req('/v1/platform/im/saved',token)['thread']['thread_id']
            messages='/v1/platform/im/threads/'+saved_id+'/messages'
            req(messages,token,{'body':'升级前的中文收藏'},201)
            upload=req('/v1/platform/uploads',token,{'filename':'实验.txt','mime_type':'text/plain','content_base64':base64.b64encode(blob).decode(),'thread_id':saved_id},201)['upload']
            assert upload['sha256']==digest
            raw='/v1/platform/uploads/'+upload['upload_id']+'/raw'
            assert req(raw,token,raw=True)==blob
            log('PASS previous user, saved message, attachment',len(blob),'bytes',digest)
        inside=app/'.botcamp-data'/'platform.sqlite'
        saved(inside,token,'internal.json','inside database')
        before=app.resolve()
        install(version,current,True)
        assert app.resolve()==before and old.encode() in command([cli,'version']).stdout
        database_hash=hashlib.sha256(inside.read_bytes()).hexdigest()
        install(version,current)
        assert inside.exists() and app.resolve()!=before and hashlib.sha256(inside.read_bytes()).hexdigest()==database_hash
        log('PASS pre-migration database bytes unchanged')
        check_external()
        assert shelf(inside,token,'internal.json')['notes'][0]['reason']=='inside database'
        log('PASS relocated SQLite shelf preserves actor binding')
        new='新相对 备注.json'
        saved(db,user,new,f'{version} relative')
        assert (home/new).is_file() and not (app/new).exists() and ((home/new).stat().st_mode&0o777)==0o600
        fresh_bytes=(home/new).read_bytes()
        log(f'PASS {version} relative note stored in caller directory with mode 0600')
        with server('upgrade'):
            token=req('/v1/platform/auth/login',body=creds)['session_token']
            assert req('/v1/platform/im/saved',token)['thread']['thread_id']==saved_id
            assert req(raw,token,raw=True)==blob
            assert '升级前的中文收藏' in json.dumps(req(messages,token),ensure_ascii=False)
            req(messages,token,{'body':'升级后的中文收藏'},201)
            log(f'PASS {version} sign-in, saved message and attachment match {old}, new write accepted')
            path='/v1/platform/collaboration'
            auth=['--api-url',base]
            assert collab([],None,1)['http_status']==400
            assert collab(['home',*auth],None,1)['http_status']==401
            h=req(path,token)
            assert collab(['home',*auth],token)==h
            assert collab(['home','--db-path',inside],token)==h
            assert req('/v1/platform/auth/logout',token,{},200)['revoked']
            assert collab(['home',*auth],token,1)['http_status']==401
            assert req(path,token,code=401)['error']['http_status']==401
            log('PASS HTTP / CLI HTTP / CLI SQLite home parity, empty collab 400, signed out 401')
            src=app/'.botcamp-data'
            result=json.loads(command([cli,'server','--data-dir',src,'--backup-dir','完整 备份']).stdout)
            assert result['ok'] and result['manifest']['blob_count']==1
            assert (home/'完整 备份'/'backup-manifest.json').exists()
            assert json.loads(command([cli,'server','--verify-backup-dir','完整 备份']).stdout)['ok']
            log('PASS guide --backup-dir and --verify-backup-dir exported 1 blob and SQLite, relative paths in caller directory')
        before=app.resolve()
        install(version,current)
        assert app.resolve()!=before
        check_external()
        assert shelf(db,user,new)['notes'][0]['reason']==f'{version} relative'
        assert (home/new).read_bytes()==fresh_bytes
        assert shelf(db,other,new,code=1)['http_status']==403
        log(f'PASS {version} reinstall retained all 3 original note sets, caller and absolute files unchanged, unrelated user denied')
        with server('restart'):
            token=req('/v1/platform/auth/login',body=creds)['session_token']
            notes=json.dumps(req(messages,token),ensure_ascii=False)
            assert '升级后的中文收藏' in notes and '升级前的中文收藏' in notes
            assert req(raw,token,raw=True)==blob
            assert shelf(inside,token,'internal.json')['notes'][0]['reason']=='inside database'
            log(f'PASS {version} reinstall old and new saved messages, attachment and internal DB note')
        restored=home/'restore'
        shutil.copytree(home/'完整 备份',restored)
        assert json.loads(command([cli,'server','--verify-backup-dir',restored]).stdout)['ok']
        with server('restored'):
            token=req('/v1/platform/auth/login',body=creds)['session_token']
            notes=json.dumps(req(messages,token),ensure_ascii=False)
            assert '升级后的中文收藏' in notes and '升级前的中文收藏' in notes
            assert req(raw,token,raw=True)==blob
            req(messages,token,{'body':'恢复写入'},201)
            log('PASS guide restore using backup filename, attachment byte match and new message')
        with server('restored'):
            token=req('/v1/platform/auth/login',body=creds)['session_token']
            assert '恢复写入' in json.dumps(req(messages,token),ensure_ascii=False)
            assert req(raw,token,raw=True)==blob
            log('PASS restored copy restart, verified new message and attachment')
log('PASS synthetic HOME removed')
