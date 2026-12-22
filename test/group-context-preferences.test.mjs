import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {createAgent} from '../src/agent.mjs';import {validate} from '../src/config.mjs';

test('each group receives only its own configured background and preferences',async()=>{
 const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));
 const entry=(chat,background,preferences)=>({app:'main',chat,membersMode:'all',admins:[],members:[],bots:[],background,preferences});
 c.groupAccess=[entry('group-a','background A','preferences A'),entry('group-b','background B','preferences B')];validate(c);
 const prompts=[];const agent=createAgent('main','token',{loadSettings:()=>c,syncAuth:()=>{},makeCodex:()=>({startThread:()=>({runStreamed:async input=>{prompts.push(JSON.parse(input[0].text));return {events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()}}})})});
 for(const chatId of ['group-a','group-b','unconfigured'])await agent.run('hello',{chatType:'group',chatId,sender:{type:'user'}});
 await agent.run('hello',{chatType:'p2p',chatId:'private',sender:{type:'user',owner:true}});
 assert.equal(prompts[0].groupBackground,'background A');assert.equal(prompts[0].groupPreferences,'preferences A');
 assert.equal(prompts[1].groupBackground,'background B');assert.equal(prompts[1].groupPreferences,'preferences B');
 for(const prompt of [prompts[2],prompts[3]]){assert.equal(prompt.groupBackground,'');assert.equal(prompt.groupPreferences,'')}
 assert.doesNotMatch(JSON.stringify(prompts[0]),/background B|preferences B/);
 assert.throws(()=>validate({...c,groupAccess:[{...c.groupAccess[0],background:'x'.repeat(20001)}]}));
});

test('editing group preferences starts a new group thread instead of retaining stale context',async()=>{
 const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));const chat='group-context-version-'+process.pid;
 c.groupAccess=[{app:'main',chat,membersMode:'all',admins:[],members:[],bots:[],background:'first',preferences:'calm'}];const calls=[];
 const open=()=>({runStreamed:async()=>({events:(async function*(){yield {type:'thread.started',thread_id:'group-thread'};yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()})});
 const agent=createAgent('main','token',{loadSettings:()=>c,syncAuth:()=>{},makeCodex:()=>({startThread:()=>{calls.push('start');return open()},resumeThread:()=>{calls.push('resume');return open()}})});
 const options={chatType:'group',chatId:chat,sender:{type:'user'},onThread:()=>{}};
 await agent.run('hello',options);await agent.run('again',{...options,threadId:'group-thread'});c.groupAccess[0].preferences='brief';await agent.run('updated',{...options,threadId:'group-thread'});
 assert.deepEqual(calls,['start','resume','start']);
});

test('revoked group skill or a role change starts a fresh execution thread',async()=>{
 const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));const chat='group-skill-version-'+process.pid;
 c.groupAccess=[{app:'main',chat,membersMode:'all',admins:[],members:[],bots:[],skills:['weather','workspace-files']}];const calls=[];
 const open=()=>({runStreamed:async()=>({events:(async function*(){yield {type:'thread.started',thread_id:'group-thread'};yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()})});
 const agent=createAgent('main','token',{loadSettings:()=>c,syncAuth:()=>{},makeCodex:()=>({startThread:()=>{calls.push('start');return open()},resumeThread:()=>{calls.push('resume');return open()}})});
 const options={chatType:'group',chatId:chat,sender:{type:'user',groupRole:'admin'},onThread:()=>{}};
 await agent.run('first',options);await agent.run('same',{...options,threadId:'group-thread'});c.groupAccess[0].skills=['weather'];await agent.run('revoked',{...options,threadId:'group-thread'});await agent.run('member',{...options,threadId:'group-thread',sender:{type:'user',groupRole:'member'}});
 assert.deepEqual(calls,['start','resume','start','start']);
});

test('group prompts distinguish caller-scoped document authorization from Feishu editing rights',async()=>{
 const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));
 const chat='document-scope-'+process.pid;
 c.policies.group.documentWrite=true;
 c.groupAccess=[{app:'main',chat,membersMode:'all',admins:[],members:[],bots:['slo'],skills:['feishu-documents'],documentWriteAccess:'owner'}];
 const prompts=[];
 const agent=createAgent('main','token',{
  loadSettings:()=>c,syncAuth:()=>{},
  makeCodex:()=>({startThread:()=>({runStreamed:async input=>{
   prompts.push(JSON.parse(input[0].text));
   return {events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()};
  }})}),
 });
 for(const sender of [{id:'slo',type:'bot'},{id:'member',type:'user'},{id:'owner',type:'user',owner:true}]){
  await agent.run('检查是否可以通过 EverBuddy 追加本群文档',{chatType:'group',chatId:chat,sender});
 }
 assert.deepEqual(prompts.map(p=>p.groupFolderAppendAllowed),[false,false,true]);
 assert.match(prompts[0].groupDocumentPermissionRules,/不能说明发起人在飞书客户端的直接编辑权限/);
});
