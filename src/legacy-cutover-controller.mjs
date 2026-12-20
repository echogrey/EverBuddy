import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createCutoverBuffer,openCutoverBuffer,snapshotCutoverActivity} from './cutover-buffer.mjs';
import {readLegacyReviewCutover} from './legacy-review-cutover.mjs';
import {readLegacyCutoverSeal} from './legacy-cutover-seal.mjs';

function syncDir(dir){const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function readMarker(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>4096||(s.mode&0o077)!==0)throw Error('切换标记无效');const x=JSON.parse(fs.readFileSync(fd,'utf8'));if(x.format!=='everbuddy-legacy-cutover-v1'||!/^[a-f0-9]{32}$/.test(x.id)||!Array.isArray(x.apps)||!x.apps.length||new Set(x.apps).size!==x.apps.length||x.apps.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id)))throw Error('切换标记无效');return x}finally{fs.closeSync(fd)}}

// The host service must wire both Feishu callbacks and skip producer startup
// when active. This controller does not stop the process or replay messages.
export function createLegacyCutoverController({privateDir,apps,pool,getScheduler,memoryTasks,memoryRequests,connecting}){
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
 return {
  get active(){return active();},
  register(id,{message,card}){if(typeof id!=='string'||typeof message!=='function'||typeof card!=='function'||active()&&!plan.apps.includes(id))throw Error('切换应用不匹配');handlers.set(id,{message,card});},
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
