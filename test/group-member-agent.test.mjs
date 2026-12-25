import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createGroupMemberAgent} from '../src/group-member-agent.mjs';
import {incomingScope} from '../src/incoming-scope.mjs';
const config=()=>{const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));c.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['member'],bots:[],skills:['weather'],background:'group background',preferences:'group preference'}];return c};
const options=()=>({chatType:'group',chatId:'group',sender:{id:'member',type:'user'},history:[{text:'group history'}],longMemory:'group memory',explicitMentionRefs:[{key:'@_user_2',name:'Alice',type:'user',id:'ou_not_exposed'}]});
test('member agent brokers only authorized tools and group context',async()=>{
 const c=config(),requests=[],calls=[],retryFlags=[];c.groupAccess[0].timezone='Europe/London';let closed=false;
 const broker={connect:async()=>{},list:async()=>[{name:'get_weather',description:'weather',inputSchema:{}},{name:'read_local_file',inputSchema:{}},{name:'browser_action',inputSchema:{}}],call:async(name,args)=>{calls.push({name,args});return {content:[{type:'text',text:'sunny'}]}},close:async()=>{closed=true}};
 const container={run:async({prompt,allowFormatRetry})=>{retryFlags.push(allowFormatRetry);requests.push(JSON.parse(prompt));return requests.length===1?{answer:'',tool:'get_weather',arguments_json:'{"city":"Shanghai"}'}:{answer:'sunny',tool:'',arguments_json:'{}'}}};
 const agent=createGroupMemberAgent({getSettings:()=>c,makeBroker:()=>broker,makeContainer:()=>container});
 assert.equal(await agent.run('weather?',options()),'sunny');assert.deepEqual(calls,[{name:'get_weather',args:{city:'Shanghai'}}]);
 assert.deepEqual(requests[0].tools.map(t=>t.name),['get_weather']);assert.match(requests[0].toolProtocol,/arguments_json/);assert.match(requests[0].toolProtocol,/下一轮 steps/);assert.equal(requests[0].groupBackground,'group background');assert.equal(requests[0].timezone,'Europe/London');assert.equal(requests[0].longTermMemory,'group memory');assert.deepEqual(requests[0].groupMentionRefs,[{key:'@_user_2',name:'Alice',type:'user'}]);assert.doesNotMatch(JSON.stringify(requests[0].groupMentionRefs),/ou_not_exposed/);assert.equal(requests[1].steps.length,1);assert.deepEqual(retryFlags,[true,false]);assert.ok(closed);
});
test('member revocation prevents a proposed tool and closes broker',async()=>{
 const c=config();let called=false,closed=false;
 const broker={connect:async()=>{},list:async()=>[{name:'get_weather',inputSchema:{}}],call:async()=>{called=true},close:async()=>{closed=true}};
 const agent=createGroupMemberAgent({getSettings:()=>c,makeBroker:()=>broker,makeContainer:()=>({run:async()=>{c.groupAccess[0].members=[];return {answer:'',tool:'get_weather',arguments_json:'{}'}}})});
 await assert.rejects(agent.run('weather?',options()),/授权已撤销/);assert.equal(called,false);assert.ok(closed);
});
test('broker closes after connection failure and invalid contexts cannot run',async()=>{
 const c=config();let closed=false;
 const agent=createGroupMemberAgent({getSettings:()=>c,makeContainer:()=>({}),makeBroker:()=>({connect:async()=>{throw Error('connect failed')},close:async()=>{closed=true}})});
 await assert.rejects(agent.run('x',options()),/connect failed/);assert.ok(closed);
 await assert.rejects(agent.run('x',{...options(),chatType:'p2p'}),/上下文无效/);
 await assert.rejects(agent.run('x',{...options(),chatId:'other'}),/未获授权/);
});
test('member web search policy is rechecked for each model step',async()=>{
 const c=config(),search=[];c.groupAccess[0].webSearchEnabled=true;
 const broker={connect:async()=>{},list:async()=>[{name:'get_weather',inputSchema:{}}],call:async()=>({content:[]}),close:async()=>{}};
 const container={run:async({webSearchEnabled})=>{search.push(webSearchEnabled);if(search.length===1){c.groupAccess[0].webSearchEnabled=false;return {answer:'',tool:'get_weather',arguments_json:'{}'}}return {answer:'ok',tool:'',arguments_json:'{}'}}};
 const agent=createGroupMemberAgent({getSettings:()=>c,makeBroker:()=>broker,makeContainer:()=>container});assert.equal(await agent.run('hi',options()),'ok');assert.deepEqual(search,[true,false]);
});
test('group admin receives updated group settings in the next model step',async()=>{
 const c=config();c.groupAccess[0].admins=['member'];let step=0,secondPrompt;const broker={connect:async()=>{},list:async()=>[{name:'update_group_profile',inputSchema:{}}],call:async()=>({content:[{type:'text',text:JSON.stringify({updated:true,background:'new facts',preferences:'new preference',verification:'verified'})}]}),close:async()=>{}};
 const agent=createGroupMemberAgent({getSettings:()=>c,makeBroker:()=>broker,makeContainer:()=>({run:async({prompt})=>{step++;if(step===1)return {answer:'',tool:'update_group_profile',arguments_json:'{}'};secondPrompt=JSON.parse(prompt);return {answer:'saved',tool:'',arguments_json:'{}'}}})});
 assert.equal(await agent.run('update',options()),'saved');assert.equal(secondPrompt.groupBackground,'new facts');assert.equal(secondPrompt.groupPreferences,'new preference');
});
test('editing an authorized skill during a model step prevents its proposed tool call',async t=>{
 const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'buddy-member-skill-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.writeFileSync(path.join(dir,'SKILL.md'),'original');
 const c=config();c.groupAccess[0].localSkillDirectories=[dir];let called=false;const broker={connect:async()=>{},list:async()=>[{name:'get_weather',inputSchema:{}}],call:async()=>{called=true},close:async()=>{}};
 const agent=createGroupMemberAgent({getSettings:()=>c,makeBroker:()=>broker,makeContainer:()=>({run:async()=>{fs.writeFileSync(path.join(dir,'SKILL.md'),'changed');return {answer:'',tool:'get_weather',arguments_json:'{}'}}})});
 await assert.rejects(agent.run('weather?',options()),/Skill 授权已变化/);assert.equal(called,false);
});
test('group image input cannot cross application scopes for the same chat',async t=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'buddy-image-app-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const one=incomingScope(dir,'main','group'),two=incomingScope(dir,'other','group');fs.mkdirSync(one,{recursive:true});fs.mkdirSync(two,{recursive:true});const image=path.join(one,'image.png');fs.writeFileSync(image,Buffer.from([137,80,78,71,13,10,26,10]));const c=config(),broker={connect:async()=>{},list:async()=>[],close:async()=>{}};const make=appId=>createGroupMemberAgent({appId,appRoot:dir,getSettings:()=>c,makeBroker:()=>broker,makeContainer:()=>({run:async()=>({answer:'ok',tool:'',arguments_json:'{}'})})});assert.equal(await make('main').run('image',{...options(),images:[image]}),'ok');c.groupAccess[0].app='other';await assert.rejects(make('other').run('image',{...options(),images:[image]}),/不属于当前群/);
});
test('member agent forwards completed container usage without changing its answer',async()=>{const observed=[],broker={connect:async()=>{},list:async()=>[],close:async()=>{}},agent=createGroupMemberAgent({getSettings:config,makeBroker:()=>broker,makeContainer:()=>({run:async({onUsage})=>{onUsage({input_tokens:10,cached_input_tokens:2,output_tokens:1,usage_scope:'turn'});return {answer:'ok',tool:'',arguments_json:'{}'}}})});assert.equal(await agent.run('hello',{...options(),onUsage:u=>observed.push(u)}),'ok');assert.equal(observed[0].input_tokens,10);});

test('ordinary group member sees the read-only bridge permission check',async()=>{
 const c=config();
 c.policies.group.documentWrite=true;
 c.groupAccess[0].skills.push('feishu-documents');
 c.groupAccess[0].documentWriteAccess='owner';
 const agent=createGroupMemberAgent({
  getSettings:()=>c,
  makeBroker:()=>({
   connect:async()=>{},list:async()=>[{name:'append_folder_document',inputSchema:{}}],
   call:async()=>{assert.fail('permission check must not call a document tool')},close:async()=>{},
  }),
  makeContainer:()=>({run:async({prompt})=>{
   const request=JSON.parse(prompt);
   assert.equal(request.groupFolderAppendAllowed,false);
   assert.match(request.groupDocumentPermissionRules,/只问权限时不执行写入/);
   assert.deepEqual(request.tools,[]);
   return {answer:'普通成员不能通过 EverBuddy 追加本群文档。',tool:'',arguments_json:'{}'};
  }}),
 });
 assert.match(await agent.run('我能通过 EverBuddy 追加文档吗？只核对权限。',options()),/不能通过 EverBuddy/);
});

test('member uses the selected group effort',async()=>{
 const c=config();c.groupAccess[0].reasoningEffort='medium';
 const agent=createGroupMemberAgent({getSettings:()=>c,makeBroker:()=>({connect:async()=>{},list:async()=>[],close:async()=>{}}),makeContainer:()=>({run:async opts=>{assert.equal(opts.reasoningEffort,'medium');return {answer:'ok',tool:'',arguments_json:'{}'}}})});
 assert.equal(await agent.run('hello',options()),'ok');
});
test('fixed group reminders use only scoped reminder tools inside member container',async()=>{
 const c=config();c.groupAccess[0].skills.push('reminders');c.groupAccess[0].webSearchEnabled=true;
 const broker={connect:async()=>{},close:async()=>{},list:async()=>['get_weather','create_reminder','list_reminders'].map(name=>({name,inputSchema:{}}))};
 const container={run:async({prompt,webSearchEnabled})=>{
  assert.equal(webSearchEnabled,false);assert.deepEqual(JSON.parse(prompt).tools.map(x=>x.name),['create_reminder','list_reminders']);
  return {answer:'ok',tool:'',arguments_json:''};
 }};
 const agent=createGroupMemberAgent({getSettings:()=>c,makeBroker:()=>broker,makeContainer:()=>container});
 assert.equal(await agent.run('明天分别提醒我读报告',options()),'ok');
});
