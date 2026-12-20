import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createCutoverBuffer,openCutoverBuffer,createCutoverGate,snapshotCutoverActivity} from '../src/cutover-buffer.mjs';

const event=(id,text='hello')=>({message:{message_id:id,chat_id:'oc_chat',chat_type:'p2p',content:JSON.stringify({text})},sender:{sender_type:'user',sender_id:{open_id:'ou_owner'}}});
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-handoff-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const dir=path.join(root,'inbox');return {root,dir,buffer:createCutoverBuffer(dir)};}

test('gated messages survive reopening and duplicates never create a second record',t=>{
 const f=fixture(t),delivered=[],gate=createCutoverGate({buffer:f.buffer,app:'main',accept:e=>delivered.push(e.message.message_id),handleCard:()=>({ok:true})});
 gate.message(event('om_before'));assert.deepEqual(delivered,['om_before']);gate.pause();
 assert.deepEqual(gate.message(event('om_during')),{captured:true,duplicate:false});assert.deepEqual(gate.message(event('om_during')),{captured:true,duplicate:true});
 const entries=openCutoverBuffer(f.dir).list();assert.equal(entries.length,1);assert.equal(entries[0].event.message.message_id,'om_during');assert.equal(fs.statSync(f.dir).mode&0o077,0);assert.equal(fs.statSync(path.join(f.dir,fs.readdirSync(f.dir)[0])).mode&0o077,0);
 assert.deepEqual(delivered,['om_before']);assert.match(gate.card({}).toast.content,/稍后/);gate.resume();assert.deepEqual(gate.card({}),{ok:true});gate.message(event('om_after'));assert.deepEqual(delivered,['om_before','om_after']);
});

test('the same message ID with changed contents and incomplete records fail closed',t=>{
 const f=fixture(t);f.buffer.capture('main',event('om_one','first'));assert.throws(()=>f.buffer.capture('main',event('om_one','different')),/内容不一致/);
 const file=path.join(f.dir,fs.readdirSync(f.dir)[0]);fs.writeFileSync(file,'{');assert.throws(()=>openCutoverBuffer(f.dir).list());assert.throws(()=>f.buffer.capture('main',event('om_one','first')));
});

test('unsafe or malformed input is never silently acknowledged',t=>{
 const f=fixture(t);assert.throws(()=>f.buffer.capture('main',event('../unsafe')));assert.throws(()=>f.buffer.capture('main',{message:{message_id:'om_1'}}));assert.equal(f.buffer.list().length,0);
 fs.chmodSync(f.dir,0o755);assert.throws(()=>openCutoverBuffer(f.dir),/不安全/);
});

test('idle requires paused ingress, stopped producers and every observed legacy queue to be empty',t=>{
 const f=fixture(t),gate=createCutoverGate({buffer:f.buffer,app:'main',accept:()=>{},handleCard:()=>{}});gate.pause();
 const bot={pending:new Set(),active:new Map(),reviewActive:new Map(),queueCounts:new Map(),quotaQueue:{inFlightKeys:new Set()}},desktop={running:false};
 const context={apps:new Map([['main',{bot,appQuotaQueue:desktop}]]),gates:new Map([['main',gate]]),expectedAppIds:['main'],pool:{active:0,waiters:[],tails:new Map()},scheduler:{active:new Set(),finishing:new Set()},memoryTasks:new Set(),memoryRequests:new Map(),connecting:new Set(),timersStopped:true};
 assert.equal(snapshotCutoverActivity(context).idle,true);
 bot.queueCounts.set('chat',1);assert.equal(snapshotCutoverActivity(context).idle,false);bot.queueCounts.clear();
 desktop.running=true;assert.equal(snapshotCutoverActivity(context).idle,false);desktop.running=false;
 context.memoryRequests.set('task',{});assert.equal(snapshotCutoverActivity(context).idle,false);context.memoryRequests.clear();
 context.timersStopped=false;assert.equal(snapshotCutoverActivity(context).idle,false);context.timersStopped=true;
 gate.resume();assert.throws(()=>snapshotCutoverActivity(context),/尚未阻断/);gate.pause();context.apps.clear();assert.throws(()=>snapshotCutoverActivity(context),/不可核验/);
});
