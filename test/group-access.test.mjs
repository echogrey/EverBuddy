import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {groupRole} from '../src/group-access.mjs';import {validate} from '../src/config.mjs';import {Store,Bot} from '../src/core.mjs';
const config=()=>JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));
const request=(who,extra={})=>({appId:'main',chatId:'group',senderId:who,senderType:'user',...extra});
test('per-group role policy isolates users and preserves old installation defaults',()=>{
 const c=config();assert.equal(groupRole(c,request('other')),null);assert.equal(groupRole(c,request('owner',{owner:true})),'owner');
 assert.equal(groupRole(c,request('bot',{senderType:'bot',owner:true})),null);
 c.groupAccess.push({app:'main',chat:'group',membersMode:'allowlist',admins:['admin'],members:['member'],bots:['bot']});
 assert.equal(groupRole(c,request('admin')),'admin');assert.equal(groupRole(c,request('member')),'member');assert.equal(groupRole(c,request('other')),null);
 assert.equal(groupRole(c,request('member',{chatId:'another'})),null);assert.equal(groupRole(c,request('bot',{senderType:'bot'})),'bot');
 assert.equal(groupRole(c,request('admin',{appId:'another'})),null);
 delete c.groupAccessDefault;delete c.groupAccess;assert.equal(groupRole(c,request('other')),'member');
});
test('configuration rejects duplicate groups and invalid access rules',()=>{
 const c=config();const g={app:'main',chat:'g',membersMode:'allowlist',admins:[],members:[],bots:[]};c.groupAccess=[g];validate(c);
 assert.throws(()=>validate({...c,groupAccess:[g,g]}));assert.throws(()=>validate({...c,groupAccess:[{...g,members:['x','x']}]}));
 assert.throws(()=>validate({...c,groupAccess:[{...g,app:'unknown'}]}));assert.throws(()=>validate({...c,groupAccessDefault:'allowlist'}));assert.throws(()=>validate({...c,groupAccess:[{...g,webSearchEnabled:'yes'}]}),/搜索开关/);
});
test('bot verifies membership at acceptance and again before queued execution',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-access-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=new Store(dir);store.data.users=['owner'];store.data.groups=['group'];let runs=0;const c=config();
 c.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['member'],bots:[]}];
 const bot=new Bot({store,botOpenId:'bot',send:async()=>{},agent:{run:async()=>{runs++;return 'ok'}},groupAccess:ctx=>groupRole(c,{...ctx,appId:'main'})});
 const event=id=>({sender:{sender_type:'user',sender_id:{open_id:'member'}},message:{message_id:id,chat_id:'group',chat_type:'group',message_type:'text',content:JSON.stringify({text:'hi'}),mentions:[{id:{open_id:'bot'}}]}});
 bot.accept(event('first'));await Promise.all([...bot.pending]);assert.equal(runs,1);
 c.groupAccess[0].members=[];bot.accept(event('second'));await Promise.all([...bot.pending]);assert.equal(runs,1);
 c.groupAccess[0].members=['member'];let release;bot.queues.set('group:group',new Promise(resolve=>release=resolve));bot.accept(event('third'));c.groupAccess[0].members=[];release();await Promise.all([...bot.pending]);assert.equal(runs,1);
});

test('group resource policy overrides only the matching app and group',async()=>{
 const {policyFor}=await import('../src/policy.mjs');const c=config();const p={...c.policies.group,documentRead:true,allowedDocuments:['doc-a']};
 c.groupAccess=[{app:'main',chat:'group',membersMode:'owner',admins:[],members:[],bots:[],policy:p}];validate(c);
 assert.equal(policyFor(c,'group',{appId:'main',chatId:'group'}).documentRead,true);
 assert.equal(policyFor(c,'group',{appId:'main',chatId:'other'}).documentRead,false);
 assert.equal(policyFor(c,'group',{appId:'other',chatId:'group'}).documentRead,false);
 assert.equal(policyFor(c,'p2p',{appId:'main',chatId:'group'}).documentRead,false);
 assert.throws(()=>validate({...c,groupAccess:[{...c.groupAccess[0],policy:{...p,allowAllDocuments:true}}]}));
});

test('tool authorization reflects member and resource revocation at each call',async()=>{
 const {authorizeTool}=await import('../src/tool-authorization.mjs');const c=config();
 const p={...c.policies.group,documentRead:true,allowedDocuments:['doc-a']};
 c.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['member'],bots:[],policy:p}];
 const ctx={appId:'main',chatId:'group',chatType:'group',senderId:'member',senderType:'user',owner:false,scheduled:false};
 assert.equal(authorizeTool(c,ctx,'read_document').documentRead,true);
 c.groupAccess[0].policy.documentRead=false;assert.throws(()=>authorizeTool(c,ctx,'read_document'),/权限已关闭/);
 c.groupAccess[0].policy.documentRead=true;c.groupAccess[0].members=[];assert.throws(()=>authorizeTool(c,ctx,'read_document'),/授权已撤销/);
 const old=config();delete old.policies.private.localFileWrite;old.policies.private.localFiles=true;
 assert.doesNotThrow(()=>authorizeTool(old,{chatType:'p2p'},'write_local_file'));
});

test('group skill restrictions apply to direct tool calls and skill instructions',async()=>{
 const {authorizeTool}=await import('../src/tool-authorization.mjs');const c=config();
 c.groupAccess=[{app:'main',chat:'group',membersMode:'all',admins:[],members:[],bots:[],skills:['weather']}];validate(c);
 const ctx={appId:'main',chatId:'group',chatType:'group',senderId:'member',senderType:'user'};
 assert.doesNotThrow(()=>authorizeTool(c,ctx,'get_weather'));
 assert.throws(()=>authorizeTool(c,ctx,'read_local_file'),/未授权此技能/);
 assert.throws(()=>authorizeTool(c,ctx,'read_skill',{name:'workspace-files'}),/未授权此技能/);
 assert.throws(()=>authorizeTool(c,{...ctx,chatId:'other'},'get_weather'),/授权已撤销/);assert.doesNotThrow(()=>authorizeTool(c,{...ctx,chatId:'other',owner:true},'get_weather'));
 assert.throws(()=>validate({...c,groupAccess:[{...c.groupAccess[0],skills:['unknown']}]}));
});

test('revoked group member cannot receive a result after the model finishes',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-revoke-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const store=new Store(dir);store.data.users=['owner'];store.data.groups=['group'];
 const c=config();c.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['member'],bots:[]}];let release;const gate=new Promise(resolve=>release=resolve);const sent=[];
 const bot=new Bot({store,botOpenId:'bot',send:async(_chat,text)=>sent.push(text),agent:{run:async()=>{await gate;return 'private result'}},groupAccess:ctx=>groupRole(c,{...ctx,appId:'main'})});
 bot.accept({sender:{sender_type:'user',sender_id:{open_id:'member'}},message:{message_id:'one',chat_id:'group',chat_type:'group',message_type:'text',content:JSON.stringify({text:'request'}),mentions:[{id:{open_id:'bot'}}]}});
 await new Promise(resolve=>setImmediate(resolve));c.groupAccess[0].members=[];release();await Promise.all([...bot.pending]);
 assert.deepEqual(sent,[]);assert.equal(store.data.jobs['group:group'].status,'failed');
});
