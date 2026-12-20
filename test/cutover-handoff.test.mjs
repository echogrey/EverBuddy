import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createCutoverBuffer,createCutoverGate} from '../src/cutover-buffer.mjs';
import {openCutoverHandoff,createHandoffTargetGate} from '../src/cutover-handoff.mjs';

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'handoff-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const bufferDir=path.join(root,'buffer'),journalDir=path.join(root,'journal');fs.mkdirSync(journalDir,{mode:0o700});const buffer=createCutoverBuffer(bufferDir);
 const event={message:{message_id:'om_one',chat_id:'oc_chat',chat_type:'p2p',content:'{}'},sender:{sender_type:'user',sender_id:{open_id:'ou_user'}}};buffer.capture('main',event);
 let authorized=true;const open=()=>openCutoverHandoff({bufferDir,journalDir,app:'main',authorize:()=>authorized});return {root,bufferDir,journalDir,buffer,event,open,revoke:()=>{authorized=false}};
}
test('records invocation without claiming task completion and refuses duplicate delivery after reopen',t=>{
 const f=fixture(t),h=f.open(),called=[];assert.equal(h.list()[0].state,'not_attempted');
 assert.deepEqual(h.attempt('om_one',e=>called.push(e.message.message_id)),{invoked:true,completed:false});
 assert.deepEqual(called,['om_one']);assert.equal(f.open().list()[0].state,'invoked');assert.throws(()=>f.open().attempt('om_one',()=>{}),/不能自动重试/);
});
test('a crash or thrown handler remains uncertain and never automatically retries',t=>{
 const f=fixture(t),h=f.open();assert.throws(()=>h.attempt('om_one',()=>{throw Error('crash')}),/crash/);
 assert.equal(f.open().list()[0].state,'uncertain');assert.throws(()=>f.open().attempt('om_one',()=>{}),/不能自动重试/);
});
test('missing authorization or changed identity never dispatches',t=>{
 const f=fixture(t),h=f.open();f.revoke();assert.throws(()=>h.attempt('om_one',()=>{}),/授权/);assert.equal(h.list()[0].state,'not_attempted');
 assert.throws(()=>openCutoverHandoff({bufferDir:f.bufferDir,journalDir:f.journalDir,app:'other',authorize:()=>true}).list(),/其他应用/);
});
test('authorization loss after persistent attempt requires review',t=>{
 const f=fixture(t);let checks=0;const h=openCutoverHandoff({bufferDir:f.bufferDir,journalDir:f.journalDir,app:'main',authorize:()=>++checks===1});
 assert.throws(()=>h.attempt('om_one',()=>assert.fail('must not dispatch')),/授权已变化/);assert.equal(f.open().list()[0].state,'uncertain');
});
test('real Bot claim followed by enqueue failure stays uncertain across restart',async t=>{
 const {Bot,Store}=await import('../src/core.mjs'),f=fixture(t),store=new Store(path.join(f.root,'state'));store.data.users=['ou_user'];store.save();
 const bot=new Bot({store,agent:{run:async()=>''},send:async()=>{}});bot.enqueue=()=>{throw Error('simulated crash after claim')};
 assert.throws(()=>f.open().attempt('om_one',event=>bot.accept(event)),/simulated crash/);
 assert.ok(store.data.seen.om_one);assert.equal(f.open().list()[0].state,'uncertain');assert.throws(()=>f.open().attempt('om_one',()=>assert.fail('must not retry')),/不能自动重试/);
});
test('a terminated handoff process leaves an uncertain durable attempt',t=>{
 const f=fixture(t),moduleUrl=new URL('../src/cutover-handoff.mjs',import.meta.url).href;
 const script=`import {openCutoverHandoff} from ${JSON.stringify(moduleUrl)};const h=openCutoverHandoff({bufferDir:process.env.HANDOFF_BUFFER,journalDir:process.env.HANDOFF_JOURNAL,app:'main',authorize:()=>true});h.attempt('om_one',()=>process.exit(37));`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',script],{env:{...process.env,HANDOFF_BUFFER:f.bufferDir,HANDOFF_JOURNAL:f.journalDir},timeout:5000});
 assert.equal(child.status,37);assert.equal(f.open().list()[0].state,'uncertain');assert.throws(()=>f.open().attempt('om_one',()=>assert.fail('must not retry')),/不能自动重试/);
});
test('old gate hands a captured event to the new Bot only once',async t=>{
 const {Bot,Store}=await import('../src/core.mjs'),f=fixture(t),old=[],gate=createCutoverGate({buffer:f.buffer,app:'main',accept:e=>old.push(e),handleCard:()=>({})});gate.pause();
 const next={...f.event,message:{...f.event.message,message_id:'om_next'}};gate.message(next);assert.equal(old.length,0);
 const store=new Store(path.join(f.root,'next-state'));store.data.users=['ou_user'];store.save();const queued=[],bot=new Bot({store,agent:{},send:async()=>{}});bot.enqueue=e=>queued.push(e.message.message_id);
 const h=f.open();assert.equal(h.attempt('om_next',e=>bot.accept(e)).invoked,true);assert.deepEqual(queued,['om_next']);assert.ok(store.data.seen.om_next);assert.throws(()=>f.open().attempt('om_next',e=>bot.accept(e)),/不能自动重试/);
});
test('target buffers new events and opens only after ordered handoff',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'target-gate-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const bufferDir=path.join(root,'buffer'),journalDir=path.join(root,'journal');fs.mkdirSync(journalDir,{mode:0o700});createCutoverBuffer(bufferDir);
 const accepted=[],gate=createHandoffTargetGate({bufferDir,journalDir,app:'main',authorize:()=>true,accept:e=>accepted.push(e.message.message_id),handleCard:()=>({normal:true})});
 const event=(id,time)=>({message:{message_id:id,chat_id:'oc_chat',create_time:String(time)},sender:{sender_id:{open_id:'ou_user'}}});gate.message(event('om_first',100));gate.message(event('om_second',200));
 assert.equal(gate.paused,true);assert.match(gate.card({}).toast.content,/稍后/);assert.throws(()=>gate.resume(),/不能打开/);assert.throws(()=>gate.attempt('om_second'),/顺序/);
 gate.attempt('om_first');gate.attempt('om_second');assert.deepEqual(accepted,['om_first','om_second']);assert.throws(()=>gate.resume(),/待核查/);gate.resolve('om_first',{outcome:'handled',evidence:'reply:om_reply1'});gate.resolve('om_second',{outcome:'not_required',evidence:'review:2'});assert.deepEqual(gate.resume(),{paused:false});gate.message(event('om_after',300));assert.deepEqual(accepted,['om_first','om_second','om_after']);assert.deepEqual(gate.card({}),{normal:true});
});
test('target refuses ambiguous or late earlier events instead of inventing an order',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'target-order-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const bufferDir=path.join(root,'buffer'),journalDir=path.join(root,'journal');fs.mkdirSync(journalDir,{mode:0o700});createCutoverBuffer(bufferDir);
 const gate=createHandoffTargetGate({bufferDir,journalDir,app:'main',authorize:()=>true,accept:()=>{},handleCard:()=>({})});const event=(id,time)=>({message:{message_id:id,chat_id:'oc_chat',create_time:String(time)},sender:{sender_id:{open_id:'ou_user'}}});
 gate.message(event('om_later',200));gate.attempt('om_later');gate.message(event('om_earlier',100));assert.throws(()=>gate.attempt('om_earlier'),/较早未交接/);assert.throws(()=>gate.resume(),/较早未交接/);
});
test('target stays paused after restart and blocks on uncertain invocation',t=>{
 const f=fixture(t),args={bufferDir:f.bufferDir,journalDir:f.journalDir,app:'main',authorize:()=>true,accept:()=>{throw Error('unknown outcome')},handleCard:()=>({})};
 const first=createHandoffTargetGate(args);assert.throws(()=>first.attempt('om_one'),/unknown outcome/);const restarted=createHandoffTargetGate({...args,accept:()=>assert.fail('must not retry')});
 assert.equal(restarted.paused,true);assert.equal(restarted.list()[0].state,'uncertain');assert.throws(()=>restarted.resume(),/不能打开/);assert.throws(()=>restarted.attempt('om_one'),/不能自动重试/);
});
test('a returned handler is not completion and restart still requires evidence',t=>{
 const f=fixture(t),args={bufferDir:f.bufferDir,journalDir:f.journalDir,app:'main',authorize:()=>true,accept:()=>{},handleCard:()=>({})};const first=createHandoffTargetGate(args);first.attempt('om_one');
 const restarted=createHandoffTargetGate(args);assert.equal(restarted.list()[0].state,'invoked');assert.throws(()=>restarted.resume(),/待核查/);assert.throws(()=>restarted.resolve('om_one',{outcome:'handled',evidence:''}),/证据/);
 restarted.resolve('om_one',{outcome:'handled',evidence:'reply:om_verified'});assert.equal(restarted.list()[0].state,'resolved');assert.equal(restarted.resume().paused,false);
});
test('after opening, lost consumer lease blocks messages and card actions',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'target-lease-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const bufferDir=path.join(root,'buffer'),journalDir=path.join(root,'journal');fs.mkdirSync(journalDir,{mode:0o700});createCutoverBuffer(bufferDir);let held=true;const accepted=[];
 const gate=createHandoffTargetGate({bufferDir,journalDir,app:'main',authorize:()=>held,continueServing:()=>held,accept:e=>accepted.push(e),handleCard:()=>({normal:true})});gate.resume();held=false;
 assert.throws(()=>gate.message({}),/共享锁/);assert.match(gate.card({}).toast.content,/稍后/);assert.deepEqual(accepted,[]);
});
test('opening is durably recorded before accepting unbuffered messages and survives restart',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'target-opened-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const bufferDir=path.join(root,'buffer'),journalDir=path.join(root,'journal');fs.mkdirSync(journalDir,{mode:0o700});createCutoverBuffer(bufferDir);
 const args={bufferDir,journalDir,app:'main',authorize:()=>true,accept:()=>{},handleCard:()=>({})},gate=createHandoffTargetGate(args);
 assert.equal(gate.wasOpened,false);gate.resume();assert.equal(gate.wasOpened,true);const restarted=createHandoffTargetGate(args);assert.equal(restarted.paused,true);assert.equal(restarted.wasOpened,true);assert.equal(restarted.resume().paused,false);
 fs.writeFileSync(path.join(journalDir,'opened.json'),'{bad');assert.throws(()=>createHandoffTargetGate(args).resume());
});
test('Feishu SDK dispatcher delivers the real event envelope to the paused target gate',async t=>{
 const lark=await import('@larksuiteoapi/node-sdk'),root=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-target-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const bufferDir=path.join(root,'buffer'),journalDir=path.join(root,'journal');fs.mkdirSync(journalDir,{mode:0o700});createCutoverBuffer(bufferDir);const accepted=[];
 const gate=createHandoffTargetGate({bufferDir,journalDir,app:'main',authorize:()=>true,accept:e=>accepted.push(e.message.message_id),handleCard:()=>({normal:true})});
 const dispatcher=new lark.EventDispatcher({loggerLevel:lark.LoggerLevel.error}).register({'im.message.receive_v1':e=>gate.message(e),'card.action.trigger':e=>gate.card(e)});
 const envelope={schema:'2.0',header:{event_type:'im.message.receive_v1',event_id:'test'},event:{message:{message_id:'om_sdk',chat_id:'oc_chat',create_time:'100'},sender:{sender_type:'user',sender_id:{open_id:'ou_user'}}}};
 assert.equal(await dispatcher.invoke(envelope,{needCheck:false}),undefined);assert.deepEqual(accepted,[]);assert.equal(gate.list()[0].messageId,'om_sdk');gate.attempt('om_sdk');assert.deepEqual(accepted,['om_sdk']);
 const card=await dispatcher.invoke({schema:'2.0',header:{event_type:'card.action.trigger'},event:{}},{needCheck:false});assert.match(card.toast.content,/稍后/);
});
