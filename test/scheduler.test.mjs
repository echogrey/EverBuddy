import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {Scheduler} from '../src/scheduler.mjs';
function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-schedule-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let date=new Date('2026-10-13T00:00:00Z'),calls=0;const jobs=[{id:'job',enabled:true,cron:'* * * * *',timezone:'Asia/Shanghai'}];const options={dir,getJobs:()=>jobs,execute:async()=>{calls++},clock:()=>date};return {options,setTime:d=>date=new Date(d),calls:()=>calls};}
test('due slot executes once across restart',async t=>{const f=setup(t);const s=new Scheduler(f.options);await s.tick();f.setTime('2026-10-13T00:01:00Z');await s.tick();await s.tick();assert.equal(f.calls(),1);const restart=new Scheduler(f.options);await restart.tick();assert.equal(f.calls(),1);});
test('disabled and stale offline slots are not delivered',async t=>{const f=setup(t);const s=new Scheduler(f.options);await s.tick();f.setTime('2026-10-13T01:00:00Z');await s.tick();assert.equal(f.calls(),0);assert.equal(s.state.job.status,'skipped');});
test('overlapping manual task rejected and failures recorded',async t=>{const f=setup(t);let finish;f.options.execute=()=>new Promise(r=>finish=r);const s=new Scheduler(f.options);const first=s.run({id:'job'});await assert.rejects(s.run({id:'job'}));finish();await first;assert.equal(s.state.job.status,'completed');s.execute=async()=>{throw Error('failed')};await s.run({id:'failure'});assert.equal(s.state.failure.status,'failed');});
test('overlapping scheduler scans start other due jobs without replaying the in-flight job',async t=>{
 const f=setup(t),jobs=['one','two'].map(id=>({id,enabled:true,cron:'* * * * *',timezone:'Asia/Shanghai'}));f.options.getJobs=()=>jobs;const calls=[],releases={};f.options.execute=job=>new Promise(resolve=>{calls.push(job.id);releases[job.id]=resolve});const s=new Scheduler(f.options);await s.tick();f.setTime('2026-10-13T00:01:00Z');
 const first=s.tick();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(calls,['one']);const second=s.tick();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(calls,['one','two']);await s.tick();assert.deepEqual(calls,['one','two']);releases.one();releases.two();await Promise.all([first,second]);assert.equal(s.state.one.status,'completed');assert.equal(s.state.two.status,'completed');
});
test('one-off schedule executes exactly once, including across restart',async t=>{const f=setup(t);f.options.getJobs=()=>[{id:'once',enabled:true,runAt:'2026-10-13T00:01:00Z'}];const s=new Scheduler(f.options);await s.tick();assert.equal(f.calls(),0);f.setTime('2026-10-13T00:01:00Z');await s.tick();await s.tick();assert.equal(f.calls(),1);const restarted=new Scheduler(f.options);await restarted.tick();f.setTime('2026-10-14T00:01:00Z');await restarted.tick();assert.equal(f.calls(),1);});
test('bounded schedules do not run before start or after end, including manual runs',async t=>{const f=setup(t),job={id:'bounded',enabled:true,cron:'0 6 * * *',timezone:'America/Los_Angeles',startAt:'2026-11-07T00:00:00-08:00',endAt:'2026-11-21T00:00:00-08:00'};f.options.getJobs=()=>[job];const s=new Scheduler(f.options);await s.tick();assert.equal(s.state.bounded.nextAt,'2026-11-07T14:00:00.000Z');await assert.rejects(()=>s.run(job,true));f.setTime('2026-11-07T14:00:00Z');await s.tick();assert.equal(f.calls(),1);f.setTime('2026-11-21T08:00:00Z');await s.tick();assert.equal(s.state.bounded.status,'expired');assert.equal(s.state.bounded.nextAt,null);await assert.rejects(()=>s.run(job,true));assert.equal(f.calls(),1);});
test('migrated tasks cannot run automatically or manually until reviewed, including after restart',async t=>{const f=setup(t),s=new Scheduler(f.options);s.state.job={status:'migration_review'};s.save();await s.tick();f.setTime('2026-10-13T00:01:00Z');await s.tick();await assert.rejects(s.run(f.options.getJobs()[0],true),/迁移.*核对/);assert.equal(f.calls(),0);assert.equal(new Scheduler(f.options).state.job.status,'migration_review');});
test('after explicit review a recurring task starts at its next future slot',async t=>{const {reviewScheduleMigration}=await import('../scripts/prepare-july-schedules.mjs'),crypto=await import('node:crypto'),f=setup(t),job=f.options.getJobs()[0],config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));config.schedules.push({...job,app:'main',chatId:'chat',type:'message',name:'reviewed',prompt:'hello',enabled:false});const staged=config.schedules.at(-1),prior={status:'migration_review',migrationOriginalEnabled:true},hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex'),s=new Scheduler(f.options);s.state=reviewScheduleMigration({config,scheduler:{job:prior},id:'job',jobDigest:hash(staged),stateDigest:hash(prior),confirmed:true});s.save();await s.tick();assert.equal(f.calls(),0);f.setTime('2026-10-13T00:01:00Z');await s.tick();assert.equal(f.calls(),1);});
test('previously claimed migrated one-shot cannot be manually replayed after review',async t=>{const f=setup(t),s=new Scheduler(f.options),job={id:'once',runAt:'2026-10-13T00:01:00Z',enabled:true};s.state.once={status:'idle',onceClaimed:true,migrationReviewedAt:'2026-10-13T00:00:00Z'};s.save();await assert.rejects(s.run(job,true),/已认领/);assert.equal(f.calls(),0);});
test('manually running an unclaimed migrated one-shot claims it before delivery and prevents later replay',async t=>{const f=setup(t),s=new Scheduler(f.options),job={id:'once',runAt:'2026-10-13T00:01:00Z',enabled:true};f.options.getJobs=()=>[job];s.getJobs=f.options.getJobs;s.state.once={status:'idle',onceClaimed:false,migrationReviewedAt:'2026-10-13T00:00:00Z'};s.save();await s.run(job,true);assert.equal(s.state.once.onceClaimed,true);f.setTime('2026-10-13T00:01:00Z');await s.tick();assert.equal(f.calls(),1);await assert.rejects(s.run(job,true),/已认领/);});
test('manual preflight synchronously rejects out-of-window and unreviewed tasks',t=>{const f=setup(t),s=new Scheduler(f.options);s.state.job={status:'migration_review'};assert.throws(()=>s.assertRunnable({id:'job'},true),/迁移.*核对/);s.state.job={};assert.throws(()=>s.assertRunnable({id:'job',startAt:'2026-10-14T00:00:00Z'},true),/有效期/);assert.doesNotThrow(()=>s.assertRunnable({id:'job'},true));});

test('an old scan cannot claim more jobs after stop, even if the scheduler restarts',async t=>{
 const f=setup(t),jobs=['first','second'].map(id=>({id,enabled:true,runAt:'2026-10-13T00:00:00Z'})),calls=[];
 let finish;
 const s=new Scheduler({...f.options,getJobs:()=>jobs,execute:job=>{calls.push(job.id);if(job.id==='first')return new Promise(resolve=>finish=resolve)}});
 t.after(()=>s.stop());
 const scan=s.tick();
 s.stop();
 assert.throws(()=>s.assertRunnable(jobs[1],true),/停止/);
 await assert.rejects(s.run(jobs[1],true),/停止/);
 await s.tick();
 s.start();
 finish();
 await scan;
 assert.deepEqual(calls,['first']);
 assert.ok(!s.state.second?.onceClaimed);
 await s.tick();
 assert.deepEqual(calls,['first','second']);
});

test('after an await, a scan discards paused, deleted and edited jobs but continues unaffected work',async t=>{
 const f=setup(t),jobs=['first','pause','remove','edit','unchanged'].map(id=>({id,enabled:true,prompt:id,runAt:'2026-10-13T00:00:00Z'})),calls=[];
 let finish;
 const s=new Scheduler({...f.options,getJobs:()=>jobs,execute:job=>{calls.push(job.prompt);if(job.id==='first')return new Promise(resolve=>finish=resolve)}});
 const scan=s.tick();
 jobs[1].enabled=false;
 jobs[3].prompt='new text';
 jobs.splice(2,1);
 finish();
 await scan;
 assert.deepEqual(calls,['first','unchanged']);
 for(const id of ['pause','remove','edit'])assert.ok(!s.state[id]?.onceClaimed);
 await s.tick();
 assert.deepEqual(calls,['first','unchanged','new text']);
});

test('an unavailable app cannot consume a one-shot or a recurring slot before delivery',async t=>{
 const f=setup(t),jobs=[{id:'once',enabled:true,runAt:'2026-10-13T00:01:00Z'},...f.options.getJobs()],calls=[];
 let ready=false;
 const options={...f.options,getJobs:()=>jobs,ready:()=>ready,execute:async job=>{calls.push(job.id);throw Error('delivery uncertain')}};
 const s=new Scheduler(options);
 s.state.once={status:'idle',onceClaimed:false,migrationReviewedAt:'2026-10-13T00:00:00Z'};
 await s.tick();
 f.setTime('2026-10-13T00:01:00Z');
 await s.tick();
 assert.equal(s.state.once.onceClaimed,false);
 assert.equal(s.state.job.nextAt,'2026-10-13T00:01:00.000Z');
 assert.throws(()=>s.assertRunnable(jobs[0],true),/未就绪/);
 await assert.rejects(s.run(jobs[0],true),/未就绪/);
 assert.deepEqual(calls,[]);
 ready=true;
 f.setTime('2026-10-13T00:01:10Z');
 await new Scheduler(options).tick();
 await new Scheduler(options).tick();
 assert.deepEqual(calls,['once','job']);
});

test('waiting for readiness does not extend the allowed delivery window',async t=>{
 const f=setup(t),jobs=[{id:'once',enabled:true,runAt:'2026-10-13T00:00:00Z'}];
 let ready=false;
 const s=new Scheduler({...f.options,getJobs:()=>jobs,ready:()=>ready});
 await s.tick();
 f.setTime('2026-10-13T00:05:01Z');
 ready=true;
 await s.tick();
 assert.equal(s.state.once.status,'skipped');
 assert.equal(f.calls(),0);
});

test('a manually claimed migrated reminder does not stop the next automatic job',async t=>{
 const f=setup(t),calls=[],weekly={id:'weekly',enabled:true,cron:'1 0 * * 2',timezone:'UTC',migrationGuard:{oncePerLocalDay:true,windowMinutes:6}};
 const jobs=[weekly,{id:'other',enabled:true,runAt:'2026-10-13T00:01:00Z'}];
 const s=new Scheduler({...f.options,getJobs:()=>jobs,execute:async job=>calls.push(job.id)});
 await s.tick();
 f.setTime('2026-10-13T00:01:05Z');
 await s.run(weekly,true);
 await s.tick();
 assert.deepEqual(calls,['weekly','other']);
 assert.equal(s.state.weekly.nextAt,'2026-10-20T00:01:00.000Z');
 assert.equal(s.state.weekly.status,'completed');
});
