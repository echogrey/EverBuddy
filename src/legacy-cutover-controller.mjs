import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createCutoverBuffer,openCutoverBuffer,snapshotCutoverActivity} from './cutover-buffer.mjs';
import {readLegacyReviewCutover} from './legacy-review-cutover.mjs';
import {readLegacyCutoverSeal} from './legacy-cutover-seal.mjs';
import {openCutoverHandoff} from './cutover-handoff.mjs';

function syncDir(dir){const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function readMarker(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>4096||(s.mode&0o077)!==0)throw Error('切换标记无效');const x=JSON.parse(fs.readFileSync(fd,'utf8'));if(x.format!=='everbuddy-legacy-cutover-v1'||!/^[a-f0-9]{32}$/.test(x.id)||!Array.isArray(x.apps)||!x.apps.length||new Set(x.apps).size!==x.apps.length||x.apps.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id)))throw Error('切换标记无效');return x}finally{fs.closeSync(fd)}}

// The host service must wire both Feishu callbacks and skip producer startup
// when active. This controller does not stop the process or replay messages.
export function createLegacyCutoverController({privateDir,apps,pool,getScheduler,memoryTasks,memoryRequests,connecting,holdsLock=()=>false}){
 const dir=fs.realpathSync(privateDir),marker=path.join(dir,'cutover-active.json'),handlers=new Map();
 let plan=null,buffer=null,timersStopped=false;
 let markerPresent=false;try{fs.lstatSync(marker);markerPresent=true}catch(e){if(e.code!=='ENOENT')throw e}
 if(markerPresent){plan=readMarker(marker);buffer=openCutoverBuffer(path.join(dir,'cutover-'+plan.id));buffer.list();}
 const active=()=>plan!==null;
 function stopProducers(){
  const scheduler=getScheduler();if(!scheduler||typeof scheduler.stop!=='function')throw Error('调度器尚未就绪');
  scheduler.stop();for(const app of apps.values()){if(!app?.bot?.quotaQueue||typeof app.bot.quotaQueue.stop!=='function')throw Error('重试队列不可核验');app.bot.quotaQueue.stop();}timersStopped=true;
 }
 function status(){
  if(!active())return {active:false};
  const gates=new Map(plan.apps.map(id=>[id,{paused:true}]));
  const activity=snapshotCutoverActivity({apps,pool,scheduler:getScheduler(),memoryTasks,memoryRequests,connecting,gates,timersStopped,expectedAppIds:plan.apps}),reviews=readLegacyReviewCutover(path.join(dir,'group-reviews.json'));
  const sealed=Boolean(readLegacyCutoverSeal(dir,plan,{optional:true}));
  return {active:true,buffered:buffer.list().length,...activity,reviews,sealed,readyForMigration:activity.idle&&reviews.safeToArchiveOnly};
 }
 function rollbackJournal({create=false}={}){
  if(!active()||plan.apps.length!==1||!holdsLock()||!readLegacyCutoverSeal(dir,plan,{optional:true}))throw Error('旧服务没有独占的已封存切换');
  const app=plan.apps[0],journalDir=path.join(dir,'cutover-rollback-'+plan.id);
  if(create){try{fs.mkdirSync(journalDir,{mode:0o700});syncDir(dir)}catch(error){if(error.code!=='EEXIST')throw error}}
  return {app,journal:openCutoverHandoff({app,journalDir,bufferDir:path.join(dir,'cutover-'+plan.id),authorize:()=>active()&&timersStopped&&holdsLock()})};
 }
 const validEvidence=value=>typeof value==='string'&&/^[A-Za-z0-9:_.-]{1,200}$/.test(value);
 function rollbackStatus(){return rollbackJournal().journal.inspect()}
 return {
  get active(){return active();},
  register(id,{message,card,claim}){if(typeof id!=='string'||typeof message!=='function'||typeof card!=='function'||active()&&!plan.apps.includes(id))throw Error('切换应用不匹配');handlers.set(id,{message,card,claim});},
  message(id,event){const handler=handlers.get(id);if(!handler)throw Error('应用接收器不存在');if(active()){buffer.capture(id,event);return;}return handler.message(event);},
  card(id,event){const handler=handlers.get(id);if(!handler)throw Error('应用接收器不存在');return active()?{toast:{type:'info',content:'服务正在切换，请稍后重新操作。'}}:handler.card(event);},
  begin(){
   if(active())throw Error('切换已经开始');if(!(apps instanceof Map)||!apps.size||connecting.size||[...apps.keys()].some(id=>!handlers.has(id)))throw Error('应用连接尚未稳定');
   const next={format:'everbuddy-legacy-cutover-v1',id:crypto.randomBytes(16).toString('hex'),apps:[...apps.keys()].sort()};
   const nextBuffer=createCutoverBuffer(path.join(dir,'cutover-'+next.id));
   const fd=fs.openSync(marker,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
   // Once the marker exists, keep ingress gated even if writing or syncing it fails.
   // A partial marker makes a restart fail closed rather than resume producers.
   plan=next;buffer=nextBuffer;
   try{fs.writeFileSync(fd,JSON.stringify(next)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd)}
   syncDir(dir);stopProducers();return status();
  },
  // Called after startup has skipped both scheduler and retry queue starts.
  confirmStartupStopped(){if(!active())throw Error('没有进行中的切换');timersStopped=true;},
  status,
  rollbackStatus,
  reconcileRollback({messageId,outcome,evidence,reviewedHandoff}={}){
   if(reviewedHandoff!==true||!validEvidence(evidence)||!['replay','not_required'].includes(outcome)||!status().idle)throw Error('须先核对飞书投递证据并等待旧服务排空');
   const {app,journal}=rollbackJournal({create:true}),handler=handlers.get(app);
   const entry=buffer.list().find(row=>row.event.message.message_id===messageId);
   if(!entry||!handler||typeof handler.claim!=='function')throw Error('缓冲消息或旧服务处理入口不存在');
   if(outcome==='not_required'){
    journal.attempt(messageId,()=>{handler.claim(messageId)},{evidence});
    return journal.resolve(messageId,{outcome,evidence});
   }
   const ordered=buffer.list().filter(row=>row.event.message.chat_id===entry.event.message.chat_id);
   const timestamps=ordered.map(row=>Number(row.event.message.create_time));
   if(ordered.length>1&&(timestamps.some(time=>!Number.isSafeInteger(time)||time<=0)||new Set(timestamps).size!==timestamps.length))throw Error('缓冲消息顺序不明确');
   const states=new Map(journal.list().map(row=>[row.messageId,row.state]));
   if(ordered.some((row,i)=>timestamps[i]<Number(entry.event.message.create_time)&&states.get(row.event.message.message_id)!=='resolved'))throw Error('须先核对该会话较早的缓冲消息');
   if(Object.hasOwn(apps.get(app)?.store?.data?.seen||{},messageId))throw Error('旧服务曾认领该消息，须先对账');
   return journal.attempt(messageId,handler.message,{evidence});
  },
  resolveRollback({messageId,outcome,evidence}={}){
   if(!status().idle)throw Error('旧服务仍有运行任务');
   const {app,journal}=rollbackJournal();
   // Preserve deduplication even when an earlier invocation ended before claim.
   if(!['not_required','handled'].includes(outcome)||!validEvidence(evidence)||!journal.list().some(row=>row.messageId===messageId&&['uncertain','invoked'].includes(row.state)))throw Error('没有待核查的回退尝试或证据无效');
   handlers.get(app).claim(messageId);
   return journal.resolve(messageId,{outcome,evidence});
  },
  finishRollback({reconciledState,reviewedDisconnectWindow}={}){
   if(reconciledState!==true||reviewedDisconnectWindow!==true||!status().idle)throw Error('须先核对状态、断线窗口及运行任务');
   const {app,journal}=rollbackJournal({create:true});
   const seen=apps.get(app)?.store?.data?.seen;
   if(!seen||journal.list().some(row=>row.state!=='resolved'||!Object.hasOwn(seen,row.messageId)))throw Error('仍有未核查或未登记防重的缓冲消息');
   // Removing the active marker commits the transition. Preserve buffer and journal for audit.
   fs.unlinkSync(marker);syncDir(dir);plan=null;buffer=null;timersStopped=false;
   getScheduler().start();for(const entry of apps.values())entry.bot.quotaQueue.start();
   return {active:false};
  },
  seal(){
   if(!status().readyForMigration)throw Error('旧服务任务或审核尚未准备好');
   if(readLegacyCutoverSeal(dir,plan,{optional:true}))return {sealed:true};
   const record={format:'everbuddy-legacy-seal-v1',id:plan.id,apps:plan.apps},file=path.join(dir,'cutover-sealed-'+plan.id+'.json');
   const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
   try{fs.writeFileSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}syncDir(dir);
   try{if(!status().readyForMigration)throw Error('封存期间旧服务状态已变化，须核查')}catch(error){fs.unlinkSync(file);syncDir(dir);throw error}return {sealed:true};
  },
  cancel(){
   const current=status();if(!current.active||!current.idle||current.buffered)throw Error('仍有运行任务或缓冲消息，不能取消切换');
   if(current.sealed)fs.unlinkSync(path.join(dir,'cutover-sealed-'+plan.id+'.json'));
   fs.unlinkSync(marker);syncDir(dir);plan=null;buffer=null;timersStopped=false;
   getScheduler().start();for(const app of apps.values())app.bot.quotaQueue.start();return {active:false};
  },
 };
}
