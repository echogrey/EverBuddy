import {isDeepStrictEqual} from 'node:util';
import fs from 'node:fs';import path from 'node:path';import {CronExpressionParser} from 'cron-parser';
function guardedDay(job,at){if(job.migrationGuard?.oncePerLocalDay!==true)return null;const next=new Date(at.getTime()+1000),due=CronExpressionParser.parse(job.cron,{tz:job.timezone,currentDate:next}).prev().toDate();if(at<due||at-due>=job.migrationGuard.windowMinutes*60000)throw Error('该迁移提醒不在原授权时间窗口');return new Intl.DateTimeFormat('en-CA',{timeZone:job.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(at);}
export class Scheduler {
 constructor({dir,getJobs,execute,clock=()=>new Date(),ready=()=>true}){
  Object.assign(this,{getJobs,execute,clock,ready});
  this.stopped=false;
  this.generation=0;
  this.file=path.join(dir,'scheduler.json');
  this.state=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file)):{};
  this.active=new Set();
  for(const s of Object.values(this.state))if(s.status==='running')s.status='interrupted';
  this.save();
 }
 save(){fs.writeFileSync(this.file+'.tmp',JSON.stringify(this.state,null,2),{mode:0o600});fs.renameSync(this.file+'.tmp',this.file);}
 #validate(job,manual,at){
  if(this.stopped)throw Error('调度器已停止');
  const s=this.state[job.id];
  if(s?.status==='migration_review')throw Error('迁移任务尚未核对');
  if(manual&&job.runAt&&s?.onceClaimed&&s.migrationReviewedAt)throw Error('迁移的一次性任务已认领，不能重放');
  if(job.startAt&&at<new Date(job.startAt)||job.endAt&&at>=new Date(job.endAt))throw Error('任务不在有效期内');
  const day=guardedDay(job,at);
  if(this.active.has(job.id))throw Error('任务正在执行');
  return day;
 }
 assertRunnable(job,manual=false){
  const day=this.#validate(job,manual,this.clock());
  if(day&&this.state[job.id]?.migrationGuardDay===day)throw Error('该迁移提醒今日已认领，不能重复执行');
  if(this.ready(job)!==true)throw Error('任务所需应用尚未就绪');
  return day;
 }
 async run(job,manual=false){
  const day=this.assertRunnable(job,manual);
  return this.#execute(job,manual,day);
 }
 async #execute(job,manual,day){
  this.active.add(job.id);
  const s=this.state[job.id]??={};
  if(day)s.migrationGuardDay=day;
  if(manual&&job.runAt&&s.migrationReviewedAt){s.onceClaimed=true;s.lastSlot=job.runAt;}
  s.status='running';delete s.error;s.startedAt=this.clock().toISOString();s.manual=manual;
  try{
   this.save();
   try{s.result=await this.execute(job);s.status='completed';}catch(e){s.status='failed';s.error=e.message;}
   s.finishedAt=this.clock().toISOString();
   s.runs=[...(s.runs||[]),{status:s.status,startedAt:s.startedAt,finishedAt:s.finishedAt,error:s.error||null,result:s.result,manual}].slice(-50);
   this.save();
   return s;
  }finally{this.active.delete(job.id);}
 }
 async tick(){
  if(this.stopped)return;
  const generation=this.generation,jobs=structuredClone(this.getJobs().filter(j=>j.enabled));
  let live;
  for(const job of jobs){
   // Interrupt a suspended scan even if the scheduler has since restarted.
   if(generation!==this.generation)return;
   if(live===null)live=new Map(this.getJobs().filter(j=>j.enabled).map(j=>[j.id,j]));
   if(live&&!isDeepStrictEqual(job,live.get(job.id)))continue;
   const now=this.clock(),s=this.state[job.id]??={};
   if(s.status==='migration_review'||this.active.has(job.id))continue;
   if(job.endAt&&now>=new Date(job.endAt)){
    if(s.status!=='expired'||s.nextAt!==null){s.status='expired';s.nextAt=null;this.save();}
    continue;
   }
   const signature=JSON.stringify([job.cron,job.timezone,job.prompt,job.chatId,job.type,job.app,job.weather,job.startAt,job.endAt]);
   const nextAfter=currentDate=>CronExpressionParser.parse(job.cron,{tz:job.timezone||'Asia/Shanghai',currentDate}).next().toISOString();
   if(job.startAt&&now<new Date(job.startAt)){
    s.signature=signature;
    const next=nextAfter(new Date(new Date(job.startAt).getTime()-1));
    if(s.nextAt!==next){s.nextAt=next;this.save();}
    continue;
   }
   if(job.runAt){
    if(s.onceClaimed)continue;
    s.nextAt=job.runAt;
   }else if(s.signature!==signature||!s.nextAt){
    s.signature=signature;s.nextAt=nextAfter(now);this.save();
   }
   const due=s.nextAt;
   if(!(new Date(due)<=now))continue;
   // Wait for readiness without spending this slot. Once attempted, even
   // an uncertain delivery remains claimed. The offline cutoff still applies.
   const missed=now-new Date(due)>300000;
   if(!missed&&this.ready(job)!==true)continue;
   const day=missed?null:this.#validate(job,false,now);
   if(job.runAt)s.onceClaimed=true;
   else s.nextAt=nextAfter(now);
   s.lastSlot=due;
   // A manual run can already have claimed today's migrated reminder.
   if(day&&s.migrationGuardDay===day){this.save();continue;}
   if(missed){
    s.status='skipped';
    s.error=job.runAt?'电脑离线期间错过一次性任务，未补发':'电脑离线期间错过任务，未补发';
    this.save();
    continue;
   }
   await this.#execute(job,false,day);
   // Refresh once after each asynchronous boundary, not once per job.
   live=null;
  }
 }
 start(){
  if(this.timer)return;
  this.stopped=false;
  this.timer=setInterval(()=>this.tick().catch(e=>console.error('scheduler_tick',e.message)),1000);
 }
 stop(){
  this.stopped=true;
  this.generation++;
  clearInterval(this.timer);
  this.timer=undefined;
 }
}
