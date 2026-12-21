import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// A cutover buffer is private, independent of the service state and never
// dispatches messages by itself. A successful capture means bytes reached disk;
// it does not prove that a message was handled or that Feishu will redeliver.
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const maxBytes=2*1024*1024;
const validApp=app=>typeof app==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(app);
const validMessage=id=>typeof id==='string'&&/^om_[A-Za-z0-9_-]{1,200}$/.test(id);
function syncDirectory(dir){const fd=fs.openSync(dir,fs.constants.O_RDONLY);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}

export function createCutoverBuffer(directory){
 const parent=fs.realpathSync(path.dirname(path.resolve(directory)));
 const dir=path.join(parent,path.basename(path.resolve(directory)));
 fs.mkdirSync(dir,{mode:0o700});
 syncDirectory(parent);
 return openCutoverBuffer(dir);
}

export function openCutoverBuffer(directory){
 const stat=fs.lstatSync(directory);
 if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o077)!==0)throw Error('切换消息缓冲目录不安全');
 const dir=fs.realpathSync(directory);
 function read(file){
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>maxBytes||(stat.mode&0o077)!==0)throw Error('切换消息记录无效');
   const raw=fs.readFileSync(fd,'utf8'),entry=JSON.parse(raw);
   if(entry.format!=='everbuddy-cutover-event-v1'||!validApp(entry.app)||!validMessage(entry.event?.message?.message_id)||entry.digest!==digest(JSON.stringify(entry.event))||path.basename(file)!==digest(entry.app+'\0'+entry.event.message.message_id)+'.json')throw Error('切换消息记录校验失败');
   return entry;
  }finally{fs.closeSync(fd)}
 }
 return {
  capture(app,event){
   if(!validApp(app)||!validMessage(event?.message?.message_id)||!event?.message?.chat_id||!event?.sender?.sender_id?.open_id)throw Error('切换消息身份不完整');
   const body=JSON.stringify(event);if(Buffer.byteLength(body)>maxBytes-1024)throw Error('切换消息过大');
   const entry={format:'everbuddy-cutover-event-v1',app,digest:digest(body),event:JSON.parse(body)};
   const file=path.join(dir,digest(app+'\0'+event.message.message_id)+'.json');
   let fd;try{fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600)}catch(e){
    if(e.code!=='EEXIST')throw e;const previous=read(file);if(previous.digest!==entry.digest)throw Error('相同消息 ID 的内容不一致');syncDirectory(dir);return {captured:true,duplicate:true};
   }
   try{fs.writeFileSync(fd,JSON.stringify(entry)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd)}
   syncDirectory(dir);
   return {captured:true,duplicate:false};
  },
  list(){return fs.readdirSync(dir).sort().map(name=>{if(!/^[a-f0-9]{64}\.json$/.test(name))throw Error('切换缓冲目录含未知文件');return read(path.join(dir,name));});},
 };
}

// Card callbacks need a timely response; a click during the gate is explicitly
// declined, not queued or represented as a successful action.
export function createCutoverGate({buffer,app,accept,handleCard}){
 if(!validApp(app)||!buffer||typeof accept!=='function'||typeof handleCard!=='function')throw Error('切换门配置无效');
 let gated=false;
 return {pause(){gated=true;},resume(){gated=false;},get paused(){return gated;},
  message(event){return gated?buffer.capture(app,event):accept(event);},
  card(event){return gated?{toast:{type:'info',content:'服务正在切换，请稍后重新操作。'}}:handleCard(event);},
 };
}

// This is an observation of in-process work, not proof that every writer or
// network frame has stopped. The caller must stop producers before relying on it.
export function snapshotCutoverActivity({apps,pool,scheduler,memoryTasks,memoryRequests,connecting,gates,timersStopped,expectedAppIds,includesSeparateReviewAndFinishing=true}){
 const sized=(x,label)=>{if(!x||!Number.isSafeInteger(x.size)||x.size<0)throw Error(label+'不可核验');return x.size};
 if(!(apps instanceof Map)||!(gates instanceof Map)||!Array.isArray(expectedAppIds)||!expectedAppIds.length||new Set(expectedAppIds).size!==expectedAppIds.length||expectedAppIds.some(id=>!validApp(id)||!apps.has(id))||apps.size!==expectedAppIds.length||typeof timersStopped!=='boolean'||!pool||!scheduler)throw Error('切换运行状态不可核验');
 const counts={connectionsChanging:sized(connecting,'应用连接'),memoryTasks:sized(memoryTasks,'记忆任务'),memoryRequests:sized(memoryRequests,'记忆请求'),poolActive:pool.active,poolWaiters:pool.waiters?.length,poolTails:sized(pool.tails,'任务队列'),scheduled:sized(scheduler.active,'调度任务'),finishing:includesSeparateReviewAndFinishing?sized(scheduler.finishing,'调度收尾'):0,pending:0,active:0,reviewActive:0,queued:0,retries:0,desktopRetry:0};
 if(!Number.isSafeInteger(counts.poolActive)||counts.poolActive<0||!Number.isSafeInteger(counts.poolWaiters)||counts.poolWaiters<0)throw Error('任务池不可核验');
 for(const [id,app] of apps){
  const gate=gates.get(id),bot=app?.bot,queue=bot?.quotaQueue,desktop=app?.appQuotaQueue||bot?.appQuotaQueue;
  if(!gate||gate.paused!==true||!bot||!queue||!desktop||typeof desktop.running!=='boolean'||!(bot.queueCounts instanceof Map))throw Error('应用尚未阻断或队列状态不可核验');
  counts.pending+=sized(bot.pending,'消息任务');counts.active+=sized(bot.active,'活动任务');if(includesSeparateReviewAndFinishing)counts.reviewActive+=sized(bot.reviewActive,'审核任务');counts.retries+=sized(queue.inFlightKeys,'重试任务');counts.desktopRetry+=Number(desktop.running);
  for(const n of bot.queueCounts.values()){if(!Number.isSafeInteger(n)||n<0)throw Error('消息队列状态不可核验');counts.queued+=n;}
 }
 return {timersStopped,counts,idle:timersStopped&&Object.values(counts).every(n=>n===0)};
}
