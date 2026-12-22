import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createLegacyCutoverController} from '../src/legacy-cutover-controller.mjs';

function fixture(t){
 const privateDir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-legacy-controller-'));t.after(()=>fs.rmSync(privateDir,{recursive:true,force:true}));
 const bot={pending:new Set(),active:new Map(),reviewActive:new Map(),queueCounts:new Map(),quotaQueue:{inFlightKeys:new Set(),stop(){this.stopped=true},start(){this.stopped=false}}},appQuotaQueue={running:false};
 const scheduler={active:new Set(),finishing:new Set(),stop(){this.stopped=true},start(){this.stopped=false}};
 const args={privateDir,apps:new Map([['main',{bot,appQuotaQueue}]]),pool:{active:0,waiters:[],tails:new Map()},getScheduler:()=>scheduler,memoryTasks:new Set(),memoryRequests:new Map(),connecting:new Set()};
 const accepted=[],register=c=>c.register('main',{message:e=>accepted.push(e.message.message_id),card:()=>({normal:true})});const controller=createLegacyCutoverController(args);register(controller);
 return {args,bot,scheduler,controller,accepted,register};
}
const event=id=>({message:{message_id:id,chat_id:'oc_chat'},sender:{sender_id:{open_id:'ou_owner'}}});

test('rollback leaves an interrupted replay unresolved and blocks reopening when another event arrives',t=>{
 const f=fixture(t),seen={},app=f.args.apps.get('main');app.store={data:{seen}};
 const args={...f.args,holdsLock:()=>true};
 const bind=controller=>controller.register('main',{
  message:()=>{throw Error('interrupted before claim')},card:()=>({}),claim:id=>{seen[id]=1},
 });
 const controller=createLegacyCutoverController(args);bind(controller);controller.begin();controller.seal();
 controller.message('main',event('om_first'));
 const input={messageId:'om_first',outcome:'replay',reviewedHandoff:true,evidence:'checked:1'};
 assert.throws(()=>controller.reconcileRollback(input),/interrupted/);
 const restarted=createLegacyCutoverController(args);bind(restarted);restarted.confirmStartupStopped();
 assert.equal(restarted.rollbackStatus()[0].state,'uncertain');
 assert.throws(()=>restarted.reconcileRollback(input),/不能自动重试/);
 const finish={reconciledState:true,reviewedDisconnectWindow:true};
 assert.throws(()=>restarted.finishRollback(finish),/未核查/);
 restarted.resolveRollback({messageId:'om_first',outcome:'not_required',evidence:'checked:2'});
 restarted.message('main',{...event('om_later'),message:{message_id:'om_later',chat_id:'oc_other'}});
 assert.throws(()=>restarted.finishRollback(finish),/未核查/);
 assert.equal(restarted.status().active,true);
});

test('begin gates new messages and does not claim idle while old work is active',t=>{
 const f=fixture(t);f.bot.pending.add('old');f.controller.message('main',event('om_before'));const started=f.controller.begin();assert.equal(started.active,true);assert.equal(started.idle,false);assert.equal(f.scheduler.stopped,true);assert.equal(f.bot.quotaQueue.stopped,true);
 f.controller.message('main',event('om_during'));assert.deepEqual(f.accepted,['om_before']);assert.equal(f.controller.status().buffered,1);assert.match(f.controller.card('main',{}).toast.content,/稍后/);f.bot.pending.clear();assert.equal(f.controller.status().idle,true);assert.throws(()=>f.controller.cancel(),/缓冲消息/);
});

test('restart restores the gate and cannot silently start producers or lose buffered messages',t=>{
 const f=fixture(t);f.controller.begin();f.controller.message('main',event('om_during'));const restarted=createLegacyCutoverController(f.args);f.register(restarted);assert.equal(restarted.active,true);assert.equal(restarted.status().idle,false);restarted.confirmStartupStopped();assert.equal(restarted.status().idle,true);assert.equal(restarted.status().buffered,1);restarted.message('main',event('om_new'));assert.equal(restarted.status().buffered,2);assert.throws(()=>restarted.cancel(),/缓冲消息/);
});

test('empty drained cutover can be cancelled and resumes the original producers',t=>{
 const f=fixture(t);f.controller.begin();assert.deepEqual(f.controller.cancel(),{active:false});assert.equal(f.scheduler.stopped,false);assert.equal(f.bot.quotaQueue.stopped,false);f.controller.message('main',event('om_after'));assert.deepEqual(f.accepted,['om_after']);
});

test('corrupt persistent marker prevents startup instead of reopening ingress',t=>{
 const f=fixture(t);f.controller.begin();fs.writeFileSync(path.join(f.args.privateDir,'cutover-active.json'),'{');assert.throws(()=>createLegacyCutoverController(f.args));
});

test('a dangling marker symlink cannot reopen ingress',t=>{
 const f=fixture(t);fs.symlinkSync(path.join(f.args.privateDir,'missing'),path.join(f.args.privateDir,'cutover-active.json'));assert.throws(()=>createLegacyCutoverController(f.args));
});

test('marker write failure keeps the running process gated and restart fails closed',t=>{
 const f=fixture(t),write=fs.writeFileSync;
 try{fs.writeFileSync=function(file,...args){if(typeof file==='number')throw Error('simulated marker failure');return write.call(this,file,...args)};assert.throws(()=>f.controller.begin(),/simulated marker failure/)}finally{fs.writeFileSync=write}
 assert.equal(f.controller.active,true);f.controller.message('main',event('om_during_failure'));
 assert.deepEqual(f.accepted,[]);assert.equal(f.controller.status().buffered,1);
 assert.throws(()=>createLegacyCutoverController(f.args));
});
test('a drained service is not ready to migrate while an active or uncertain legacy review exists',t=>{
 const f=fixture(t),file=path.join(f.args.privateDir,'group-reviews.json');assert.equal(f.controller.begin().readyForMigration,true);
 fs.writeFileSync(file,JSON.stringify({draft:{state:'pending',createdAt:Date.now()}}));let status=f.controller.status();assert.equal(status.idle,true);assert.equal(status.reviews.activePending,1);assert.equal(status.readyForMigration,false);
 assert.throws(()=>f.controller.seal(),/尚未准备好/);
 fs.writeFileSync(file,JSON.stringify({draft:{state:'pending',createdAt:Date.now()-86400001}}));assert.equal(f.controller.status().readyForMigration,true);
 assert.equal(f.controller.seal().sealed,true);assert.equal(f.controller.status().sealed,true);
 fs.writeFileSync(file,JSON.stringify({draft:{state:'uncertain',createdAt:0}}));assert.equal(f.controller.status().readyForMigration,false);
});
test('cancelling an empty sealed handoff removes the seal and restarts producers',t=>{const f=fixture(t);f.controller.begin();f.controller.seal();assert.deepEqual(f.controller.cancel(),{active:false});assert.equal(fs.readdirSync(f.args.privateDir).some(x=>x.startsWith('cutover-sealed-')),false);assert.equal(f.scheduler.stopped,false)});

test('a verified empty rollback reopens without a pre-existing journal',t=>{
 const f=fixture(t);
 f.args.apps.get('main').store={data:{seen:{}}};
 const controller=createLegacyCutoverController({...f.args,holdsLock:()=>true});
 f.register(controller);
 controller.begin();
 controller.seal();
 assert.equal(fs.readdirSync(f.args.privateDir).some(name=>name.startsWith('cutover-rollback-')),false);
 assert.deepEqual(controller.finishRollback({reconciledState:true,reviewedDisconnectWindow:true}),{active:false});
 controller.message('main',event('om_after'));
 assert.deepEqual(f.accepted,['om_after']);
 assert.equal(f.scheduler.stopped,false);
});
