import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {validate} from '../src/config.mjs';
import {Bot,Store} from '../src/core.mjs';
import {relayHistory,bindRelays, receiveRelay, collectRelay} from '../src/session-relay.mjs';

function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'relay-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));
 config.apps[0].enabled=true;
 const rule={enabled:true,name:'游戏反馈',senders:['member'],threadId:crypto.randomUUID(),directory:root};
 const group={app:'main',chat:'group',membersMode:'allowlist',members:['member','other'],admins:[],bots:['bot'],sessionRelays:[rule]};
 config.groupAccess=[group];
 bindRelays({},config);
 validate(config);
 const state={groups:['group'],users:['owner']};
 const event={sender:{sender_type:'user',sender_id:{open_id:'member'}},message:{
  message_type:'text',message_id:'om_test',chat_id:'group',chat_type:'group',create_time:String(Date.now()+1),
  content:JSON.stringify({text:'@_user_1 /接力 游戏反馈 进度条不动'}),mentions:[{key:'@_user_1',id:{open_id:'buddy'}}]}};
 const original={message_id:'om_test',chat_id:'group',msg_type:'text',sender:{id:'member',sender_type:'user'},body:{content:event.message.content}};
 const env={root,loadConfig:()=>config,readState:()=>state,threadId:rule.threadId,cwd:root,fetchSource:async()=>original};
 const send=()=>receiveRelay({...env,app:'main',botOpenId:'buddy',event});
 const read=(args={})=>collectRelay({...env,...args});
 return {config,group,rule,root,event,original,state,send,read,env};
}

test('a relay is bound to a single thread, real directory and explicit people',t=>{
 const {config,group,rule,root}=fixture(t);
 for(const changes of [{threadId:'latest'},{directory:'/'},{senders:[]},{name:'two words'},{shell:'bad'}]){
  const invalid=structuredClone(config);Object.assign(invalid.groupAccess[0].sessionRelays[0],changes);
  assert.throws(()=>validate(invalid));
 }
 config.groupAccess.push({...group,chat:'second'});assert.throws(()=>validate(config));config.groupAccess.pop();
 const link=path.join(root,'link');fs.symlinkSync(root,link);rule.directory=link;
 assert.throws(()=>bindRelays({},config));
});

test('source recheck, target, stop, duplicate and completion',async t=>{
 const {send,read,original,root,state,group}=fixture(t);
 assert.match(send(),/排队/);assert.match(send(),/已受理/);
 assert.deepEqual(await read({threadId:crypto.randomUUID()}),[]);
 assert.deepEqual(await read({cwd:path.dirname(root)}),[]);
 const [item]=await read();assert.equal(item.feedback,undefined);
 assert.equal((await read({read:item.id}))[0].untrustedFeedback,'进度条不动');
 assert.equal((await read()).length,1);
 state.groups=[];assert.deepEqual(await read(),[]);state.groups=['group'];
 group.members=[];assert.deepEqual(await read(),[]);group.members=['member'];
 const {content}=original.body;original.body.content='{}';await assert.rejects(read({read:item.id}));original.body.content=content;
 await read({finish:item.id});assert.deepEqual(await read(),[]);
});

test('old tasks cannot be redirected, re-enabled or read after revocation',async t=>{
 const {send,read,rule,config,group}=fixture(t);send();
 const previous=structuredClone(config);rule.enabled=false;bindRelays(previous,config);
 assert.deepEqual(await read(),[]);
 const disabled=structuredClone(config);rule.enabled=true;bindRelays(disabled,config);
 assert.deepEqual(await read(),[]);
 delete group.sessionRelays;assert.deepEqual(await read(),[]);
});

test('ordinary chat stays separate and unauthorized relay requests never reach the model',async t=>{
 const {root,send,event,read}=fixture(t);
 const store=new Store(path.join(root,'bot'));store.data.groups=['group'];
 const replies=[];let runs=0;
 const bot=new Bot({store,botOpenId:'buddy',send:async(_,v)=>replies.push(v),agent:{run:async()=>{runs++;return {text:'answer'}}}});
 bot.sessionRelay=send;
 event.sender.sender_id.open_id='other';
 bot.accept(event);await Promise.all(bot.pending);
 assert.equal(runs,0);assert.match(replies[0],/未授权/);
 assert.deepEqual(await read(),[]);
 event.sender.sender_id.open_id='member';event.message.message_id='om_allowed';
 bot.accept(event);await Promise.all(bot.pending);
 assert.match(replies[1],/排队/);assert.equal(runs,0);
 event.message.content='{"text":"你好"}';assert.equal(send(),null);
});

test('history is app/group scoped, excludes feedback and distinguishes reading from closing',async t=>{
 const {root,config,send,read,group}=fixture(t);send();
 const history=()=>relayHistory(root,config,'main','group');
 assert.deepEqual(relayHistory(root,config,'other','group'),[]);
 assert.deepEqual(relayHistory(root,config,'main','other'),[]);
 const [{id}]=await read();assert.equal(history()[0].collected,null);
 await assert.rejects(read({finish:id}),/先核对/);
 await read({read:id});assert.ok(history()[0].collected);assert.equal(history()[0].finished,null);
 await read({finish:id});assert.ok(history()[0].finished);
 delete group.sessionRelays;assert.equal(history()[0].active,false);
 assert.equal(JSON.stringify(history()).includes('进度条不动'),false);
 assert.equal(fs.readFileSync(path.join(root,'.private','session-relay.sqlite')).includes('进度条不动'),false);
});

test('revoking during source lookup blocks delivery and leaves no collection record',async t=>{
 const {send,read,root,config,original,rule}=fixture(t);send();const [{id}]=await read();
 await assert.rejects(read({read:id,fetchSource:async()=>{rule.enabled=false;return original}}),/失效/);
 assert.equal(relayHistory(root,config,'main','group')[0].collected,null);
});

test('changing one grant rotates only that grant and stale control centers cannot undo revocation',async t=>{
 const {send,read,rule,group,config}=fixture(t);
 send();const initial=structuredClone(config),old=rule.generation;
 group.sessionRelays.push({...rule,name:'勘误',threadId:crypto.randomUUID()});bindRelays(initial,config);
 assert.equal(rule.generation,old);assert.equal((await read()).length,1);
 const previous=structuredClone(config);rule.threadId=crypto.randomUUID();bindRelays(previous,config);
 assert.notEqual(rule.generation,old);assert.deepEqual(await read({threadId:rule.threadId}),[]);
 assert.throws(()=>bindRelays(config,previous),/刷新/);
});

test('wrong app, missing mention, bot, private chat and pre-grant requests do not enter the inbox',async t=>{
 const {read,send,event,env}=fixture(t);
 assert.match(receiveRelay({...env,app:'other',botOpenId:'buddy',event}),/未授权/);
 event.message.chat_type='p2p';assert.equal(send(),null);
 event.message.chat_type='group';event.sender.sender_type='bot';assert.equal(send(),'');
 event.sender.sender_type='user';event.message.create_time='1';assert.match(send(),/授权期/);
 event.message.mentions=[];assert.equal(send(),null);
 assert.deepEqual(await read(),[]);
});
