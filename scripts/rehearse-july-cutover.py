import os,shutil,json,hashlib,socket,subprocess,time,urllib.request,urllib.error,re,signal,argparse,tempfile
if not __debug__:raise RuntimeError('rehearsal requires assertions enabled')
parser=argparse.ArgumentParser(description='Run an isolated synthetic Agent July to EverBuddy handoff rehearsal; does not connect to Feishu.')
parser.add_argument('legacy_root',help='existing Agent July source directory')
parser.add_argument('stage',help='verified legacy cutover draft directory')
args=parser.parse_args();base=os.path.dirname(os.path.dirname(os.path.realpath(__file__)));legacy=os.path.realpath(args.legacy_root);draft=os.path.realpath(args.stage)
check=subprocess.run(['node',os.path.join(base,'scripts/prepare-legacy-cutover.mjs'),'verify',draft],cwd=base,capture_output=True,text=True,timeout=15)
if check.returncode!=0:raise RuntimeError('cutover draft verification failed')
manifest=json.load(open(os.path.join(draft,'manifest.json')))
if manifest.get('sourceRoot')!=legacy:raise RuntimeError('draft belongs to a different legacy source')
work=os.path.realpath(tempfile.mkdtemp(prefix='everbuddy-cutover-rehearsal-'));old=os.path.join(work,'old');target=os.path.join(work,'target');stage=os.path.join(draft,'patched');fake_home=os.path.join(work,'fake-home');os.mkdir(fake_home,0o700);fake_groups=os.path.join(fake_home,'groups');os.mkdir(fake_groups,0o700)
isolated_env={'PATH':os.environ.get('PATH','/usr/bin:/bin'),'HOME':fake_home,'JULY_GROUPS_ROOT':fake_groups,'TMPDIR':work}
browser_stub=os.path.join(fake_home,'Workspaces/July/skills/external/web-access/scripts');os.makedirs(browser_stub,mode=0o700);open(os.path.join(browser_stub,'scoped-browser.mjs'),'w').write("export class ScopedBrowserManager{async close(){} async run(){throw Error('browser disabled in rehearsal')}}")
for dst,src in [(old,legacy),(target,base)]:
 os.mkdir(dst,0o700)
 for d in ['src','scripts','skills']:
  source=os.path.join(src,d)
  if os.path.isdir(source):shutil.copytree(source,os.path.join(dst,d),symlinks=True)
 os.mkdir(os.path.join(dst,'config'),0o700);os.makedirs(os.path.join(dst,'.private/apps'),mode=0o700);os.makedirs(os.path.join(dst,'.private/main'),mode=0o700);os.symlink(os.path.join(base,'node_modules'),os.path.join(dst,'node_modules'))
for name in ['main.mjs','center.mjs','cutover-buffer.mjs','cutover-handoff.mjs','legacy-cutover-controller.mjs','legacy-review-cutover.mjs','legacy-cutover-seal.mjs','service-lock.mjs']:shutil.copy2(os.path.join(stage,name),os.path.join(old,'src',name))
# The legacy implementation contains machine-specific absolute paths. Redirect all
# such references inside the test copy, including paths not used in this run.
for current,dirs,files in os.walk(os.path.join(old,'src'),followlinks=False):
 for name in files:
  file=os.path.join(current,name)
  if os.path.islink(file) or not name.endswith(('.js','.mjs')):continue
  text=open(file,encoding='utf8').read();text=re.sub(r'/Users/[^/\s"\']+/',fake_home+'/',text);open(file,'w',encoding='utf8').write(text)
with socket.socket() as sock:sock.bind(('127.0.0.1',0));oldport=sock.getsockname()[1]
with socket.socket() as sock:sock.bind(('127.0.0.1',0));newport=sock.getsockname()[1]
def config(dst,source,port):
 c=json.load(open(os.path.join(source,'config/buddy.example.json')))
 for a in c['apps']:a['enabled']=a['id']=='main';a.pop('credentialSource',None);a['credentials']='.private/apps/main.env'
 for j in c['schedules']:j['enabled']=False
 c['port']=port
 json.dump(c,open(os.path.join(dst,'config/buddy.json'),'w'))
 open(os.path.join(dst,'.private/apps/main.env'),'w').write('FEISHU_APP_ID=cli_fake\n'+'FEISHU_APP_'+'SECRET'+'=fake\n')
 json.dump({'users':['ou_owner'],'pairing':None,'threads':{},'seen':{},'jobs':{},'groups':[],'chats':{'oc_chat':{'type':'p2p'}}},open(os.path.join(dst,'.private/main/state.json'),'w'))
 return c
oldconfig=config(old,legacy,oldport)
review_file=os.path.join(old,'.private/group-reviews.json');json.dump({'synthetic':{'state':'pending','createdAt':int(time.time()*1000)}},open(review_file,'w'))
for dst in [old,target]:
 main=os.path.join(dst,'src/main.mjs');s=open(main).read();s=s.replace("import * as lark from '@larksuiteoapi/node-sdk'","import * as lark from './fake-lark.mjs'")
 if "import * as lark from './fake-lark.mjs'" not in s or s.count('const brokerToken=crypto.randomBytes')!=1:raise RuntimeError('unrecognized service entry')
 s=s.replace('const brokerToken=crypto.randomBytes',"Scheduler.prototype.start=function(){};QuotaQueue.prototype.start=function(){};\nconst brokerToken=crypto.randomBytes")
 if dst==old:
  real="const directory=JSON.parse(fs.readFileSync(GROUPS_IDENTITIES,'utf8'));const ownerId=directory.identities?.june?.feishuOpenId;if(!/^ou_[a-zA-Z0-9]+$/.test(ownerId||''))throw Error('June 身份未验证，拒绝启动');"
  assert s.count(real)==1;s=s.replace(real,"const directory={identities:{june:{feishuOpenId:'ou_owner'}}};const ownerId='ou_owner';")
 open(main,'w').write(s)
 event='om_old' if dst==old else 'om_new';timestamp=100 if dst==old else 200
 trigger="process.on('SIGUSR1',()=>d.handles['im.message.receive_v1'](event))" if dst==old else "d.handles['im.message.receive_v1'](event);process.on('SIGUSR1',()=>d.handles['im.message.receive_v1']({...event,message:{...event.message,message_id:'om_live',create_time:'300'}}));process.on('SIGUSR2',()=>d.handles['im.message.receive_v1']({...event,message:{...event.message,message_id:'om_waiting',create_time:'400'}}))"
 fake="export const LoggerLevel={error:0};export class Client{async request(){return {code:0,bot:{open_id:'ou_bot',app_name:'fake'}}}};export class EventDispatcher{constructor(){this.handles={}}register(h){this.handles=h;return this}};export class WSClient{constructor(){this.state='disconnected'}getConnectionStatus(){return {state:this.state}}async start({eventDispatcher:d}){this.state='connected';const event={message:{message_id:'"+event+"',chat_id:'oc_chat',chat_type:'p2p',message_type:'text',create_time:'"+str(timestamp)+"',content:JSON.stringify({text:'/ping'})},sender:{sender_type:'user',sender_id:{open_id:'ou_owner'}}};"+trigger+"}close(){this.state='disconnected'}}"
 open(os.path.join(dst,'src/fake-lark.mjs'),'w').write(fake)
 open(os.path.join(dst,'src/feishu.mjs'),'w').write("import fs from 'node:fs';import path from 'node:path';export class Feishu{constructor(o){Object.assign(this,o)}async request(route,options={}){if(options.method==='POST'){fs.appendFileSync(path.join(this.root,'fake-sends.log'),'sent\\n');const hold=path.join(this.root,'hold-test-send');while(fs.existsSync(hold))await new Promise(resolve=>setTimeout(resolve,20));}return {message_id:'om_fake_reply',items:[]}}} export function documentId(x){return x} export function outputFile(root,name){return name}")
processes=[]
def interrupted(_signal,_frame):raise KeyboardInterrupt()
signal.signal(signal.SIGTERM,interrupted)
def start(dst,port):
 p=subprocess.Popen(['node','src/main.mjs'],cwd=dst,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True,env=isolated_env);processes.append(p);url='http://127.0.0.1:'+str(port)
 for _ in range(120):
  if p.poll() is not None:raise RuntimeError('isolated process exited: '+p.stderr.read()[-1000:])
  try:
   html=urllib.request.urlopen(url+'/',timeout=.3).read().decode();m=re.search("const token='([^']+)'",html)
   if m:
    owner=subprocess.run(['/usr/sbin/lsof','-nP','-t','-iTCP:'+str(port),'-sTCP:LISTEN'],capture_output=True,text=True,timeout=3)
    if owner.returncode!=0 or owner.stdout.strip()!=str(p.pid):raise RuntimeError('local test port belongs to another process')
    return p,url,m.group(1)
  except Exception:time.sleep(.05)
 raise RuntimeError('isolated process did not start')
def stop(p):
 if p.poll() is None:p.terminate()
 try:p.wait(timeout=8)
 except subprocess.TimeoutExpired:p.kill();p.wait()
def post(url,token,route,obj):
 req=urllib.request.Request(url+route,data=json.dumps(obj).encode(),headers={'Origin':url,'X-Buddy-Token':token,'Content-Type':'application/json'},method='POST')
 try:
  with urllib.request.urlopen(req,timeout=5) as res:return res.status,json.load(res)
 except urllib.error.HTTPError as e:return e.code,json.load(e)
def backup_command(action,*directories):
 result=subprocess.run(['node','scripts/state-backup.mjs',action,*directories],cwd=target,env=isolated_env,capture_output=True,text=True,check=True,timeout=15)
 return json.loads(result.stdout)
try:
 op,ou,ot=start(old,oldport);rc,beg=post(ou,ot,'/api/cutover',{'action':'begin'});assert rc==200 and beg['active'] and beg['idle'] and not beg['readyForMigration'] and beg['reviews']['activePending']==1,('old begin',rc,beg)
 json.dump({'synthetic':{'state':'sent'}},open(review_file,'w'));rc,reviewed=post(ou,ot,'/api/cutover',{'action':'status'});assert rc==200 and reviewed['readyForMigration'],('old review readiness',rc,reviewed)
 rc,sealed=post(ou,ot,'/api/cutover',{'action':'seal'});assert rc==200 and sealed.get('sealed'),('old seal',rc,sealed)
 os.kill(op.pid,signal.SIGUSR1)
 for _ in range(50):
  rc,oldstate=post(ou,ot,'/api/cutover',{'action':'status'})
  if oldstate.get('buffered')==1:break
  time.sleep(.05)
 assert oldstate.get('buffered')==1,('old capture',oldstate)
 marker=json.load(open(os.path.join(old,'.private/cutover-active.json')));cutid=marker['id'];stop(op)
 c=config(target,base,newport);journal=os.path.join(target,'.private','cutover-journal-'+cutid);os.mkdir(journal,0o700);buffer=os.path.join(old,'.private','cutover-'+cutid)
 c['legacyConsumerLock']={'legacyRoot':old,'expectedPatchedMain':hashlib.sha256(open(os.path.join(old,'src/main.mjs'),'rb').read()).hexdigest()};c['cutoverTarget']={'app':'main','bufferDir':buffer,'journalDir':journal};json.dump(c,open(os.path.join(target,'config/buddy.json'),'w'))
 before=os.path.join(work,'before-trial');after=os.path.join(work,'after-trial')
 backup_command('backup',before)
 np,nu,nt=start(target,newport)
 blocked=subprocess.run(['node','src/main.mjs'],cwd=old,capture_output=True,text=True,timeout=8,env=isolated_env);assert blocked.returncode!=0 and '服务锁已存在' in blocked.stderr,'shared exclusion failed'
 rc,state=post(nu,nt,'/api/cutover',{'action':'status'});assert rc==200 and {x['messageId'] for x in state['messages']}=={'om_old','om_new'},('target capture',rc,state)
 rc,_=post(nu,nt,'/api/cutover',{'action':'attempt','messageId':'om_new'});assert rc==400,'out of order accepted'
 for msg in ['om_old','om_new']:
  rc,res=post(nu,nt,'/api/cutover',{'action':'attempt','messageId':msg});assert rc==200 and res['invoked'],('attempt',msg,res)
 rc,_=post(nu,nt,'/api/cutover',{'action':'resume','reviewedDisconnectWindow':True});assert rc==400,'unverified messages allowed'
 for _ in range(100):
  f=os.path.join(target,'fake-sends.log')
  if os.path.exists(f) and len(open(f).read().splitlines())>=2:break
  time.sleep(.05)
 assert os.path.exists(f) and len(open(f).read().splitlines())==2,'fake responses not delivered exactly twice'
 for msg in ['om_old','om_new']:
  rc,res=post(nu,nt,'/api/cutover',{'action':'resolve','messageId':msg,'outcome':'handled','evidence':'mock:'+msg});assert rc==200,('resolve',res)
 rc,res=post(nu,nt,'/api/cutover',{'action':'resume','reviewedDisconnectWindow':True});assert rc==200 and not res['paused'],('resume',res)
 hold=os.path.join(target,'hold-test-send');open(hold,'w').close();os.kill(np.pid,signal.SIGUSR1)
 for _ in range(100):
  if len(open(f).read().splitlines())==3:break
  time.sleep(.05)
 assert len(open(f).read().splitlines())==3,'live reply did not enter the send call'
 rc,res=post(nu,nt,'/api/cutover',{'action':'beginRollback'});assert rc==200 and res['paused'] and res['rollingBack'],('pause target for rollback',res)
 rc,_=post(nu,nt,'/api/cutover',{'action':'resume','reviewedDisconnectWindow':True});assert rc==400,'rollback target reopened'
 rc,res=post(nu,nt,'/api/cutover',{'action':'status'});assert rc==200 and not res['activity']['idle'] and res['activity']['counts']['pending']>0,('busy rollback',res)
 os.unlink(hold)
 for _ in range(100):
  rc,res=post(nu,nt,'/api/cutover',{'action':'status'})
  if rc==200 and res['activity']['idle']:break
  time.sleep(.05)
 assert rc==200 and res['activity']['idle'],('rollback failed to drain',res)
 os.kill(np.pid,signal.SIGUSR1);os.kill(np.pid,signal.SIGUSR2)
 for _ in range(100):
  rc,res=post(nu,nt,'/api/cutover',{'action':'status'})
  if rc==200 and len(res['messages'])==4:break
  time.sleep(.05)
 assert rc==200 and len(res['messages'])==4 and len(open(f).read().splitlines())==3,'closed target processed or lost a buffered message'
 stop(np)
 backup_command('backup',after);delta=backup_command('compare',before,after)['areas']
 assert delta['applicationState']['changed']==1 and delta['cutover']['added']==8,('rollback delta',delta)
 legacy_backup=os.path.join(work,'legacy-stopped')
 subprocess.run(['node','--input-type=module','-e',"import {backupState} from './scripts/state-backup.mjs';backupState(process.argv[1],process.argv[2])",old,legacy_backup],cwd=target,env=isolated_env,capture_output=True,text=True,check=True,timeout=15)
 inspection=subprocess.run(['node','scripts/inspect-july-rollback.mjs',legacy_backup,after,cutid],cwd=target,env=isolated_env,capture_output=True,text=True,check=True,timeout=15)
 rows={entry['messageId']:entry for entry in json.loads(inspection.stdout)['messages']}
 assert rows['om_live']['state']=='not_attempted' and rows['om_live']['targetClaimed'] and rows['om_live']['disposition']=='hold_for_delivery_reconciliation',rows
 assert rows['om_waiting']['disposition']=='verify_unclaimed' and not rows['om_waiting']['targetClaimed'],rows
 assert rows['om_old']['resolution']=={'outcome':'handled','evidence':'mock:om_old'} and rows['om_new']['disposition']=='verify_recorded_resolution',rows
 op2,ou2,ot2=start(old,oldport);rc,back=post(ou2,ot2,'/api/cutover',{'action':'status'});assert rc==200 and back['active'] and back['buffered']==4,('rollback state',back)
 rc,cancel=post(ou2,ot2,'/api/cutover',{'action':'cancel'});assert rc==400,'unsafe old resume accepted'
 rc,_=post(ou2,ot2,'/api/cutover',{'action':'finishRollback','reconciledState':True,'reviewedDisconnectWindow':True});assert rc==400,'pending buffer allowed rollback completion'
 for msg in ['om_old','om_new','om_live']:
  rc,result=post(ou2,ot2,'/api/cutover',{'action':'reconcileRollback','messageId':msg,'outcome':'not_required','evidence':'mock:'+msg,'reviewedHandoff':True});assert rc==200 and result['resolved'],('skip confirmed message',msg,result)
 rc,result=post(ou2,ot2,'/api/cutover',{'action':'reconcileRollback','messageId':'om_waiting','outcome':'replay','evidence':'mock:verified_unclaimed','reviewedHandoff':True});assert rc==200 and result['invoked'],('return buffered message',result)
 old_sends=os.path.join(old,'fake-sends.log')
 for _ in range(100):
  if os.path.exists(old_sends) and open(old_sends).read().count('sent')==1:break
  time.sleep(.05)
 assert os.path.exists(old_sends) and open(old_sends).read().count('sent')==1,'legacy replay count differs'
 stop(op2);op2,ou2,ot2=start(old,oldport)
 rc,_=post(ou2,ot2,'/api/cutover',{'action':'reconcileRollback','messageId':'om_waiting','outcome':'replay','evidence':'mock:repeat','reviewedHandoff':True});assert rc==400,'legacy replay repeated after restart'
 rc,result=post(ou2,ot2,'/api/cutover',{'action':'resolveRollback','messageId':'om_waiting','outcome':'handled','evidence':'mock:old_reply'});assert rc==200 and result['resolved'],result
 rc,result=post(ou2,ot2,'/api/cutover',{'action':'finishRollback','reconciledState':True,'reviewedDisconnectWindow':True});assert rc==200 and result['active'] is False,result
 os.kill(op2.pid,signal.SIGUSR1);time.sleep(.2)
 assert open(old_sends).read().count('sent')==1,'a skipped message was sent again after reopening'
 print(json.dumps({'activeReviewBlocked':True,'oldGatedAndBuffered':True,'sharedLockPreventedOverlap':True,'targetCapturedBoth':True,'orderedOnce':True,'unverifiedBlocked':True,'fakeResponses':3,'rollbackDrained':True,'rollbackInventoryVerified':True,'targetResumed':True,'rollbackBackupDelta':delta,'rollbackOldPaused':True,'rollbackBlockedByBuffer':True,'syntheticMessageRollbackComplete':True,'realFeishuUsed':False,'productionTouched':False}))
finally:
 for p in processes:
  if p.poll() is None:stop(p)
