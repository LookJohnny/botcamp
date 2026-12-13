"""Test on a disposable hosted macOS runner with synthetic data."""
from pathlib import Path
import json, os, subprocess as sp, time, tempfile, urllib.request as http, uuid
assert os.getenv('GITHUB_ACTIONS') == 'true' and os.uname().machine == 'arm64'
assert sp.run(['pgrep','-x','BotCamp']).returncode == 1
home=Path(tempfile.mkdtemp()).resolve()
data=home/'state'
env=dict(PATH='/usr/bin:/bin:/usr/sbin:/sbin',HOME=str(home),CFFIXED_USER_HOME=str(home),TMPDIR=str(home)+'/',BOTCAMP_DESKTOP_DATA_DIR=str(data),BOTCAMP_REMOTE_SERVER_URL='')
def install(v):
    image=Path('BotCamp-'+v+'-macos-arm64.dmg').absolute()
    mount=home/('disk'+v)
    mount.mkdir()
    sp.run(['hdiutil','attach','-readonly','-nobrowse','-noautoopen','-mountpoint',mount,image],check=True)
    try:
        app=home/'测试 安装'/'BotCamp.app'
        if app.exists(): app.rename(home/'previous.app')
        sp.run(['ditto',mount/'BotCamp.app',app],check=True)
        sp.run(['codesign','--verify','--deep','--strict',app],check=True)
        assert sp.check_output(['plutil','-extract','CFBundleShortVersionString','raw',app/'Contents/Info.plist']).decode().strip()==v
    finally: sp.run(['hdiutil','detach',mount],check=True)
    return app/'Contents/MacOS/BotCamp'
def req(path,body=None,token=None):
    headers={'Content-Type':'application/json'}
    if token:headers['Authorization']='Bearer '+token
    r=http.Request(url+path,None if body is None else json.dumps(body).encode(),headers)
    with http.urlopen(r,timeout=6) as resp:return json.load(resp)
creds=dict(handle='nativeqa',password=uuid.uuid4().hex)
for phase in ('old','upgrade','reopen'):
    if phase!='reopen': exe=install('1.7.0' if phase=='old' else '1.7.3')
    logs=data/'logs'
    if logs.exists():logs.rename(home/('prior-logs-'+phase))
    app=sp.Popen([exe,'--require-new-instance'],env=env,cwd=home,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    try:
        seen={}
        for _ in range(180):
            assert app.poll() is None,'native app exit'
            for service in ('api','runner','worker'):
                log=logs/(service+'.log')
                if not log.is_file():continue
                for ln in log.read_text(errors='replace').splitlines():
                    try: row=json.loads(ln)
                    except ValueError:continue
                    if row.get('event')=='botcamp_'+service+'_started':seen[service]=row
            if len(seen)==3:break
            time.sleep(.25)
        assert len(seen)==3,list(seen)
        url=seen['api']['url']
        assert url.startswith('http://127.0.0.1:') and seen['runner']['initial_heartbeat_ok']
        assert req('/readyz')['ready']
        if phase=='old':
            token=req('/v1/platform/auth/register',{**creds,'display_name':'QA'})['session_token']
            key=req('/v1/platform/im/saved',token=token)['thread']['thread_id']
            path='/v1/platform/im/threads/'+key+'/messages'
            req(path,{'body':'synthetic_record_A'},token)
        else:
            token=req('/v1/platform/auth/login',creds)['session_token']
            lines=json.dumps(req(path,token=token))
            assert 'synthetic_record_A' in lines
            if phase=='upgrade':req(path,{'body':'synthetic_record_B'},token)
            else:assert 'synthetic_record_B' in lines
            assert sp.run([exe,'--require-new-instance'],cwd=home,env=env,timeout=15).returncode==75
            assert sp.run([exe],cwd=home,env=env,timeout=15).returncode==0
            assert app.poll() is None and req('/readyz')['ready']
        print('PASS native',phase,'three services, heartbeat, readyz, saved message',flush=True)
    finally:
        if app.poll() is None:app.terminate()
        app.wait(timeout=15)
        time.sleep(3)
