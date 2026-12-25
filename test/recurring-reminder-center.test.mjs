import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {once} from 'node:events';import {startCenter} from '../src/center.mjs';
import os from 'node:os';import path from 'node:path';import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
test('member recurring reminders require explicit request and current group admin permission',async t=>{let config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));config.schedules=[];config.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['ou_member'],bots:[],skills:['reminders'],memberRecurringReminders:true}];const context={scope:{app:'main',chat:'group',type:'group',topic:''},owner:false,senderType:'user',senderId:'ou_member',sourceId:'source',originalText:'每周一提醒开会'},store={data:{users:['owner'],groups:['group'],history:{},observedBots:{},mentionDirectory:{}}};const server=startCenter({apps:new Map([['main',{store}]]),scheduler:{state:{}},brokerToken:'cap',memoryRequests:new Map([['ctx',context]]),loadConfig:()=>structuredClone(config),saveConfig:c=>{config=structuredClone(c)},port:0});await once(server,'listening');t.after(()=>server.close());const call=async()=>fetch('http://127.0.0.1:'+server.address().port+'/internal/reminders',{method:'POST',headers:{'Content-Type':'application/json','X-Buddy-Capability':'cap'},body:JSON.stringify({context:'ctx',action:'createRecurring',args:{text:'开会',cron:'0 9 * * 1',timezone:'Asia/Singapore'}})});context.originalText='提醒开会';assert.notEqual((await call()).status,200);assert.equal(config.schedules.length,0);context.originalText='每周一提醒开会';assert.equal((await call()).status,200);assert.equal(config.schedules.length,1);config.groupAccess[0].memberRecurringReminders=false;context.sourceId='different';assert.notEqual((await call()).status,200);assert.equal(config.schedules.length,1);});
test('member MCP can create an authorized recurring reminder without sending a message',async t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-recurring-mcp-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));for(const dir of ['src','skills'])fs.cpSync(new URL('../'+dir,import.meta.url),path.join(root,dir),{recursive:true});fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'),'dir');for(const dir of ['config','.private/apps'])fs.mkdirSync(path.join(root,dir),{recursive:true});let config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));config.schedules=[];config.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['ou_member'],bots:[],skills:['reminders'],memberRecurringReminders:true}];fs.writeFileSync(path.join(root,'config/buddy.json'),JSON.stringify(config));fs.writeFileSync(path.join(root,'.private/apps/main.env'),[['FEISHU_APP_ID','fake'],['FEISHU_APP_SECRET','fake']].map(x=>x.join('=')).join('\n')+'\n');const context={scope:{app:'main',chat:'group',type:'group',topic:''},owner:false,senderType:'user',senderId:'ou_member',sourceId:'source',originalText:'每周一提醒开会',recordTask:async()=>{}},store={data:{users:['owner'],groups:['group'],history:{},observedBots:{},mentionDirectory:{}}};const server=startCenter({apps:new Map([['main',{store}]]),scheduler:{state:{}},brokerToken:'cap',memoryRequests:new Map([['ctx',context]]),loadConfig:()=>structuredClone(config),saveConfig:c=>{config=structuredClone(c)},port:0});await once(server,'listening');t.after(()=>server.close());const transport=new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/feishu-mcp.mjs')],env:{PATH:process.env.PATH,HOME:root,BUDDY_APP:'main',BUDDY_CHAT_ID:'group',BUDDY_CHAT_TYPE:'group',BUDDY_REMINDER_ONLY:'true',BUDDY_USER_ID:'ou_member',BUDDY_SENDER_TYPE:'user',BUDDY_OWNER:'false',BUDDY_REQUEST_PLAN:'true',BUDDY_MEMORY_CONTEXT:'ctx',BUDDY_BROKER_TOKEN:'cap',BUDDY_CENTER_PORT:String(server.address().port)}}),client=new Client({name:'test',version:'1'});await client.connect(transport);t.after(()=>client.close());
 assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['create_recurring_reminder','create_reminder','list_mention_targets','list_reminders','set_task_plan','update_task_step']);
 await client.callTool({name:'set_task_plan',arguments:{steps:[{id:'r',goal:'recurring reminder',kind:'action',executor:'slo'}]}});const result=await client.callTool({name:'create_recurring_reminder',arguments:{text:'开会',cron:'0 9 * * 1',timezone:'Asia/Singapore',task_step_id:'r'}});assert.equal(result.isError,undefined);assert.equal(JSON.parse(result.content[0].text).created,true);assert.equal(config.schedules.length,1);});
test('explicitly negated group reminder cannot be created by the broker',async t=>{const config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));config.schedules=[];config.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['ou_member'],bots:[],skills:['reminders'],oneTimeReminderMentionPolicy:'explicit'}];const context={scope:{app:'main',chat:'group',type:'group',topic:''},owner:false,senderType:'user',senderId:'ou_member',sourceId:'source',originalText:'不要提醒小林开会'},store={data:{users:['owner'],groups:['group'],history:{},observedBots:{},mentionDirectory:{group:{ou_friend:{id:'ou_friend',name:'小林',type:'user'}}}}};let writes=0;const server=startCenter({apps:new Map([['main',{store}]]),scheduler:{state:{}},brokerToken:'cap',memoryRequests:new Map([['ctx',context]]),loadConfig:()=>config,saveConfig:()=>writes++,port:0});await once(server,'listening');t.after(()=>server.close());const call=()=>fetch('http://127.0.0.1:'+server.address().port+'/internal/reminders',{method:'POST',headers:{'content-type':'application/json','X-Buddy-Capability':'cap'},body:JSON.stringify({context:'ctx',action:'create',args:{text:'开会',delay_seconds:60,mentions:['ou_friend']}})});assert.equal((await call()).status,400);
 context.originalText='别提醒小林开会';assert.equal((await call()).status,400);
 context.originalText='分别提醒小林开会，先私聊审核';assert.equal((await call()).status,400);assert.equal(writes,0);
 context.originalText='11点和15点分别提醒小林开会';assert.equal((await call()).status,200);assert.equal(writes,1);});

test('private one-time reminder distinguishes a scoped safeguard from an explicit refusal',async t=>{
 const config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));
 config.schedules=[];
 const context={
  scope:{app:'main',chat:'dm',type:'private'},owner:true,senderType:'user',senderId:'owner',sourceId:'source',
 };
 const server=startCenter({
  apps:new Map([['main',{store:{data:{users:['owner']}}}]]),scheduler:{state:{}},
  brokerToken:'cap',memoryRequests:new Map([['ctx',context]]),
  loadConfig:()=>structuredClone(config),saveConfig:next=>{config.schedules=next.schedules},port:0,
 });
 await once(server,'listening');
 t.after(()=>server.close());
 const call=originalText=>{
  context.originalText=originalText;
  return fetch('http://127.0.0.1:'+server.address().port+'/internal/reminders',{
   method:'POST',headers:{'Content-Type':'application/json','X-Buddy-Capability':'cap'},
   body:JSON.stringify({context:'ctx',action:'create',args:{text:'验收提醒送达 10A',delay_seconds:180}}),
  });
 };
 const safeguard='别创建其他任务或修改已有提醒。';
 for(const text of [safeguard,'请用 create_reminder 工具。不要创建提醒。'+safeguard,'请用 create_reminder 工具，'+safeguard+'不要设置提醒。']){
  const response=await call(text);
  assert.equal(response.status,400);
  assert.match(await response.text(),/本轮明确要求不要创建提醒/);
 }
 assert.equal(config.schedules.length,0);
 const response=await call('验收 10A：请用 EverBuddy 的 create_reminder 工具，在 3 分钟后仅向当前私聊发送一次固定文字「验收提醒送达 10A」。这是一条测试提醒，'+safeguard);
 assert.equal(response.status,200,await response.clone().text());
 assert.equal(config.schedules.length,1);
 assert.equal(config.schedules[0].prompt,'验收提醒送达 10A');
});
