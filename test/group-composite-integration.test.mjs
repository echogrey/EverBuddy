import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {once} from 'node:events';import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';import {startCenter} from '../src/center.mjs';import {createGroupReviewQueue} from '../src/group-review.mjs';
test('MCP stages a composite preview and private confirmation performs both actions once',async t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'composite-mcp-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));for(const dir of ['src','skills'])fs.cpSync(new URL('../'+dir,import.meta.url),path.join(root,dir),{recursive:true});fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'),'dir');for(const dir of ['config','.private/apps'])fs.mkdirSync(path.join(root,dir),{recursive:true});const config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));config.policies.group.imageGeneration=true;fs.writeFileSync(path.join(root,'config/buddy.json'),JSON.stringify(config));fs.writeFileSync(path.join(root,'.private/apps/main.env'),[['FEISHU_APP_ID','fake'],['FEISHU_APP_SECRET','fake']].map(x=>x.join('=')).join('\n')+'\n');let generations=0;const events=[],store={data:{users:['owner'],groups:['group']},save(){}},queue=createGroupReviewQueue({store,app:'main',privateChatFor:()=> 'private',authorizeGroup:()=>true,authorizeImage:()=>true,inspectImage:()=>({file:'image',sha256:'a'.repeat(64)}),groupLabelFor:()=> 'Family',previewSchedule:()=>({name:'reminder',next_at:'2026-12-03T00:00:00Z'}),commitSchedule:async()=>{events.push('create');return {created:true,id:'schedule'}},sendPrivate:async()=>{events.push('preview');return {message_id:'notice',deliveryVerified:true}},sendPrivateImage:async()=>{events.push('preview-image');return {message_id:'preview-image',deliveryVerified:true}},sendGroupImage:async()=>{events.push('send-image');return {message_id:'image-message',deliveryVerified:true}}}),context={scope:{app:'main',chat:'group',type:'group'},owner:true,senderType:'user',senderId:'owner',sourceId:'source',originalText:'帮我画图并设置提醒，先私聊审核',recordTask:async()=>{}},server=startCenter({apps:new Map([['main',{store,groupReviews:queue}]]),scheduler:{state:{}},brokerToken:'cap',memoryRequests:new Map([['ctx',context]]),loadConfig:()=>config,saveConfig:()=>{},ownerReviewImageGenerate:async()=>{generations++;return 'image'},port:0});await once(server,'listening');t.after(()=>server.close());const transport=new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/feishu-mcp.mjs')],env:{PATH:process.env.PATH,HOME:root,BUDDY_APP:'main',BUDDY_CHAT_ID:'group',BUDDY_CHAT_TYPE:'group',BUDDY_USER_ID:'owner',BUDDY_SENDER_TYPE:'user',BUDDY_OWNER:'true',BUDDY_REQUEST_PLAN:'true',BUDDY_MEMORY_CONTEXT:'ctx',BUDDY_BROKER_TOKEN:'cap',BUDDY_CENTER_PORT:String(server.address().port)}}),client=new Client({name:'test',version:'1'});await client.connect(transport);t.after(()=>client.close());const direct=async(route,body)=>fetch('http://127.0.0.1:'+server.address().port+route,{method:'POST',headers:{'Content-Type':'application/json','X-Buddy-Capability':'cap'},body:JSON.stringify({context:'ctx',...body})});assert.equal((await direct('/internal/group-image-review',{prompt:'image'})).status,400);assert.equal((await direct('/internal/group-schedule-review',{schedule:{}})).status,400);assert.equal(generations,0);await client.callTool({name:'set_task_plan',arguments:{steps:[{id:'r',goal:'preview both',kind:'action',executor:'slo'}]}});const args={prompt:'picture',name:'reminder',reminder_text:'hello',timezone:'UTC',cron:'0 9 * * *',task_step_id:'r'};const result=await client.callTool({name:'prepare_group_image_schedule_review',arguments:args});assert.equal(result.isError,undefined);const id=JSON.parse(result.content[0].text).id;assert.deepEqual(events,['preview','preview-image']);const done=await queue.approve({scope:{app:'main',chat:'private',type:'private'},senderId:'owner',senderType:'user',owner:true,originalText:'确认执行 '+id},id);assert.equal(done.imageSent,true);assert.equal(done.scheduled,true);assert.deepEqual(events,['preview','preview-image','send-image','create']);context.originalText='不要画图片，只设置提醒先私聊审核';assert.equal((await direct('/internal/group-image-schedule-review',{prompt:'picture',schedule:{}})).status,400);assert.equal(generations,1);});

test('owner stages a group card and reminder together through MCP', async t => {
 const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'card-reminder-mcp-')));
 t.after(() => fs.rmSync(root, {recursive:true, force:true}));
 for (const dir of ['src', 'skills']) {
  fs.cpSync(new URL('../'+dir,import.meta.url),path.join(root,dir),{recursive:true});
 }
 fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'),'dir');
 for (const dir of ['config', '.private/apps', 'group']) {
  fs.mkdirSync(path.join(root,dir),{recursive:true});
 }
 const groupDirectory=path.join(root,'group');
 const config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));
 config.groupAccess=[{app:'main',chat:'group',membersMode:'owner',admins:['owner'],members:[],bots:[],ownerRuntimeEnabled:true,ownerRuntimeDirectory:groupDirectory}];
 fs.writeFileSync(path.join(root,'config/buddy.json'),JSON.stringify(config));
 fs.writeFileSync(path.join(root,'.private/apps/main.env'),['FEISHU_APP_ID','FEISHU_APP_SECRET'].map(key=>[key,'fake'].join('=')).join('\n')+'\n');
 const events=[];
 let cardAllowed=true, acknowledgeCard=true, releaseCard;
 const cardReceipt=new Promise(resolve => {releaseCard=resolve});
 const store={data:{users:['owner'],groups:['group']},save(){}};
 const queue=createGroupReviewQueue({
  store,app:'main',privateChatFor:()=> 'private',authorizeGroup:()=>true,authorizeCard:()=>cardAllowed,
  previewSchedule:()=>({next_at:'2026-12-23T09:00:00Z'}),
  sendPrivate:async (chat,content)=>{
   assert.equal(chat,'private');
   assert.match(content,/卡片内容：.*投票/);
   assert.match(content,/提醒：/);
   events.push('preview');
   return {message_id:'preview',deliveryVerified:true};
  },
  sendGroupCard:async (ctx,card)=>{
   assert.equal(ctx.scope.chat,'group');
   assert.equal(card.title,'投票');
   events.push('card');
   await cardReceipt;
   return {message_id:'card',deliveryVerified:acknowledgeCard};
  },
  commitSchedule:async ()=>{events.push('reminder');return {created:true,id:'reminder'};},
 });
 const context={scope:{app:'main',chat:'group',type:'group'},owner:true,senderType:'user',senderId:'owner',
  sourceId:'card-request',ownerHostDirectory:groupDirectory,originalText:'请发一张投票卡片并设置提醒，先私聊审核',recordTask:()=>{}};
 const server=startCenter({apps:new Map([['main',{store,groupReviews:queue}]]),scheduler:{state:{}},brokerToken:'cap',
  memoryRequests:new Map([['ctx',context]]),loadConfig:()=>config,saveConfig:()=>{},port:0});
 await once(server,'listening');
 t.after(()=>server.close());
 const transport=new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/feishu-mcp.mjs')],
  env:{PATH:process.env.PATH,HOME:root,BUDDY_APP:'main',BUDDY_CHAT_ID:'group',BUDDY_CHAT_TYPE:'group',
   BUDDY_USER_ID:'owner',BUDDY_SENDER_TYPE:'user',BUDDY_OWNER:'true',BUDDY_OWNER_HOST:'true',
   BUDDY_REQUEST_PLAN:'true',BUDDY_MEMORY_CONTEXT:'ctx',BUDDY_BROKER_TOKEN:'cap',BUDDY_CENTER_PORT:String(server.address().port)}});
 const client=new Client({name:'test',version:'1'});
 await client.connect(transport);
 t.after(()=>client.close());
 const plan=await client.callTool({name:'set_task_plan',arguments:{steps:[{id:'both',goal:'preview card and reminder',kind:'action',executor:'slo'}]}});
 assert.equal(plan.isError,undefined,JSON.stringify(plan));
 const args={card:{title:'投票',body:'选一天',choices:['周五','周六']},
  schedule:{name:'提醒',prompt:'投票截止',timezone:'UTC',cron:'0 9 * * *'},task_step_id:'both'};
 const requestSingle=(route,body)=>fetch('http://127.0.0.1:'+server.address().port+'/internal/'+route,{
  method:'POST',headers:{'Content-Type':'application/json','X-Buddy-Capability':'cap'},
  body:JSON.stringify({context:'ctx',...body}),
 });
 for(const [route,body] of [['group-card-review',{card:args.card}],['group-schedule-review',{schedule:args.schedule}]]){
  const response=await requestSingle(route,body);
  assert.equal(response.status,400);
  assert.match((await response.json()).error,/卡片和提醒须一起/);
 }
 assert.deepEqual(events,[]);
 const ready=await client.callTool({name:'prepare_group_review_composite',arguments:args});
 assert.equal(ready.isError,undefined,JSON.stringify(ready));
 const {id}=JSON.parse(ready.content[0].text);
 assert.deepEqual(events,['preview']);
 const confirm={scope:{app:'main',chat:'private',type:'private'},senderId:'owner',
  senderType:'user',owner:true,originalText:'确认执行 '+id};
 cardAllowed=false;
 await assert.rejects(queue.approve(confirm,id),/组合操作未全部完成/);
 assert.deepEqual(events,['preview']);
 cardAllowed=true;
 const first=queue.approve(confirm,id);
 await assert.rejects(queue.approve(confirm,id),/已处理/);
 releaseCard();
 assert.deepEqual((await first).steps,{card:'verified',schedule:'created'});
 assert.deepEqual(events,['preview','card','reminder']);

 context.sourceId='another-request';
 context.originalText='别发卡片，只设置提醒';
 const rejected=await client.callTool({name:'prepare_group_review_composite',arguments:args});
 assert.equal(rejected.isError,true);
 assert.deepEqual(events,['preview','card','reminder']);

 acknowledgeCard=false;
 const staged=await queue.prepareComposite({...context,originalText:'请发卡片并设置提醒'},{
  card:args.card,schedule:{...args.schedule,type:'message'},
 });
 const second={...confirm,originalText:'确认执行 '+staged.id};
 await assert.rejects(queue.approve(second,staged.id),/组合操作未全部完成/);
 await assert.rejects(queue.approve(second,staged.id),/已处理/);
 assert.deepEqual(events,['preview','card','reminder','preview','card']);
 assert.deepEqual((await queue.listPendingDetailed(confirm)).find(d=>d.id===staged.id).steps,
  {card:'unknown',schedule:'not_started'});
});
