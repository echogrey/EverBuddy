import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {groupRole} from '../src/group-access.mjs';import {validate} from '../src/config.mjs';import {Store,Bot} from '../src/core.mjs';
const config=()=>JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));
const request=(who,extra={})=>({appId:'main',chatId:'group',senderId:who,senderType:'user',...extra});
test('group document writes obey the configured role and live revocation',async()=>{
 const {authorizeTool}=await import('../src/tool-authorization.mjs');const c=config(),policy={...c.policies.group,documentRead:true,documentWrite:true,folderDocumentRead:true,folderDocumentWrite:true,allowedFolders:['folder']};c.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:['admin'],members:['member'],bots:['bot'],skills:['feishu-documents'],policy,documentWriteAccess:'admin'}];validate(c);
 const ctx={appId:'main',chatId:'group',chatType:'group',senderType:'user',scheduled:false};for(const [id,owner] of [['owner',true],['admin',false]])assert.doesNotThrow(()=>authorizeTool(c,{...ctx,senderId:id,owner},'append_folder_document'));assert.doesNotThrow(()=>authorizeTool(c,{...ctx,senderId:'member'},'read_folder_document'));for(const name of ['append_document','append_folder_document','create_document','insert_document_image'])assert.throws(()=>authorizeTool(c,{...ctx,senderId:'member'},name),/文档写入/);assert.throws(()=>authorizeTool(c,{...ctx,senderType:'bot',senderId:'bot'},'create_document'),/文档写入/);
 c.groupAccess[0].documentWriteAccess='owner';assert.throws(()=>authorizeTool(c,{...ctx,senderId:'admin'},'append_document'),/文档写入/);delete c.groupAccess[0].documentWriteAccess;assert.doesNotThrow(()=>authorizeTool(c,{...ctx,senderId:'member'},'append_document'));c.groupAccess[0].documentWriteAccess='invalid';assert.throws(()=>validate(c),/文档写入/);
});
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
 assert.throws(()=>validate({...c,groupAccess:[{...g,app:'unknown'}]}));assert.throws(()=>validate({...c,groupAccessDefault:'allowlist'}));assert.throws(()=>validate({...c,groupAccess:[{...g,defaultFolder:'not-authorized'}]}),/默认文件夹/);assert.doesNotThrow(()=>validate({...c,groupAccess:[{...g,defaultFolder:'folder-a',policy:{...c.policies.group,allowedFolders:['folder-a']}}]}));assert.throws(()=>validate({...c,groupAccess:[{...g,webSearchEnabled:'yes'}]}),/搜索开关/);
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

test('owner pairing revoked during a group task blocks progress and final delivery',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-owner-revoke-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const store=new Store(dir);store.data.users=['owner'];store.data.groups=['group'];const sent=[];const c=config();
 const bot=new Bot({store,botOpenId:'bot',send:async(_chat,text)=>sent.push(text),groupAccess:ctx=>groupRole(c,{...ctx,appId:'main'}),agent:{run:async(_text,o)=>{store.data.users=[];await o.onUserProgress('working');return 'group result'}}});
 bot.accept({sender:{sender_type:'user',sender_id:{open_id:'owner'}},message:{message_id:'one',chat_id:'group',chat_type:'group',message_type:'text',content:JSON.stringify({text:'request'}),mentions:[{id:{open_id:'bot'}}]}});await Promise.all([...bot.pending]);assert.deepEqual(sent,[]);assert.equal(store.data.jobs['group:group'].status,'failed');
});
test('bot removed from global allowlist cannot receive an in-flight group result',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-bot-revoke-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const store=new Store(dir);store.data.users=['owner'];store.data.groups=['group'];const sent=[],c=config();c.groupAccess=[{app:'main',chat:'group',membersMode:'owner',admins:[],members:[],bots:['peer']}];let policy={enabled:true,allowlist:['peer'],maxRounds:3,cooldownSeconds:5};
 const bot=new Bot({store,botOpenId:'bot',send:async(_chat,text)=>sent.push(text),botMessages:()=>policy,groupAccess:ctx=>groupRole(c,{...ctx,appId:'main'}),agent:{run:async()=>{policy={...policy,allowlist:[]};return 'group result'}}});
 await bot.handle({sender:{sender_type:'bot',sender_id:{open_id:'peer'}},message:{message_id:'one',chat_id:'group',chat_type:'group',message_type:'text',content:JSON.stringify({text:'request'}),mentions:[{id:{open_id:'bot'}}]}});assert.deepEqual(sent,[]);assert.equal(store.data.jobs['group:group'].status,'failed');
});
test('per-group bot reply switch respects global allowlist and revocation during a turn',async t=>{const {groupBotPolicy}=await import('../src/group-access.mjs');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-group-bot-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const store=new Store(dir);store.data.users=['owner'];store.data.groups=['group'];const c=config();c.botMessages={enabled:true,allowlist:['peer'],maxRounds:3,cooldownSeconds:0};c.groupAccess=[{app:'main',chat:'group',membersMode:'owner',admins:[],members:[],bots:['peer'],botReplyEnabled:true}];assert.equal(groupBotPolicy(c,'main','group').enabled,true);assert.equal(groupBotPolicy({...c,botMessages:{...c.botMessages,enabled:false}},'main','group').enabled,false);let sent=0,runs=0;const bot=new Bot({store,botOpenId:'bot',send:async()=>{sent++},botMessages:chat=>groupBotPolicy(c,'main',chat),groupAccess:x=>groupRole(c,{...x,appId:'main'}),agent:{run:async()=>{runs++;c.groupAccess[0].botReplyEnabled=false;return 'result'}}});const e={sender:{sender_type:'bot',sender_id:{open_id:'peer'}},message:{chat_type:'group',chat_id:'group',message_id:'m',message_type:'text',content:JSON.stringify({text:'@bot hello'}),mentions:[{key:'@bot',id:{open_id:'bot'}}]}};bot.accept(e);await Promise.all([...bot.pending]);assert.equal(runs,1);assert.equal(sent,0);const second=structuredClone(e);second.message.message_id='m2';bot.accept(second);await Promise.all([...bot.pending]);assert.equal(runs,1);assert.throws(()=>validate({...c,botMessages:config().botMessages,groupAccess:[{...c.groupAccess[0],botReplyEnabled:'no'}]}),/互聊开关/);});
