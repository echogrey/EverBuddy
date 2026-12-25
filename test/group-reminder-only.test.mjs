import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createAgent} from '../src/agent.mjs';
import {reminderOnlyRequest} from '../src/group-reminder-only.mjs';
import {reminderAction} from '../src/reminders.mjs';
const request='明天11点、15点、17点和19点分别提醒 Alex 整理会议记录';
test('fixed reminders use a fresh restricted thread even when owner host is enabled',async()=>{
 const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));
 c.groupAccess=[{app:'test',chat:'group',admins:[],members:[],bots:[],membersMode:'owner',ownerRuntimeEnabled:true,ownerRuntimeDirectory:process.cwd(),webSearchEnabled:true}];
 const agent=createAgent('test','fake',{loadSettings:()=>c,syncAuth:()=>{},makeCodex:({config})=>{
  assert.equal(config.mcp_servers.buddy.env.BUDDY_REMINDER_ONLY,'true');
  assert.equal(config.mcp_servers.buddy.env.BUDDY_OWNER_HOST,'false');
  assert.equal(config.features.shell_tool,false);
  return {startThread(opts){
   assert.equal(opts.webSearchMode,'disabled');
   return {runStreamed:async ([input])=>{
    const p=JSON.parse(input.text);assert.equal(p.userMessage,request);assert.match(p.rules,/create_reminder/);assert.ok(!p.ownerHostRules);
    return {events:[{type:'item.completed',item:{type:'agent_message',text:'ok'}},{type:'turn.completed'}]};
   }};
  }};
 }});
 assert.equal(await agent.run('history plus input',{originalText:request,threadId:'old',chatType:'group',chatId:'group',sender:{id:'owner',type:'user',owner:true}}),'ok');
});
test('research, changes, explicit review and composite requests stay outside fixed reminders',()=>{
 for(const s of ['查一下文档再提醒我','提醒我并生成图片','先私聊审核再提醒','取消提醒','查询天气后提醒','搜索资料再提醒','调整已有提醒'])assert.equal(reminderOnlyRequest(s),false,s);
});
test('four times in one message remain distinct and replay is idempotent',()=>{
 const config={groupAccess:[{app:'main',chat:'group',oneTimeReminderMentionPolicy:'explicit'}],schedules:[]};
 for(let i=0;i<2;i++)for(const hour of [11,15,17,19]){
 const r=reminderAction({context:{scope:{type:'group',chat:'group',app:'main',topic:'topic'},senderType:'user',senderId:'ou_owner',sourceId:'msg',originalText:request},targets:[{type:'user',name:'Alex',id:'ou_alex'}],action:'create',args:{text:'整理会议记录',mentions:['ou_alex'],run_at:'2026-12-25T'+hour+':00:00+08:00'},load:()=>config,save:()=>{},now:new Date('2026-12-24T04:00Z')});
 assert.equal(r.created,true);assert.equal(Boolean(r.existing),!!i);
 }
 assert.equal(config.schedules.length,4);assert.deepEqual(config.schedules.map(j=>j.runAt.slice(11,16)),['03:00','07:00','09:00','11:00']);
});
test('recipient research is distinct from bot research',()=>{
 assert.equal(reminderOnlyRequest('明天11点提醒我查资料'),true);
 assert.equal(reminderOnlyRequest('先查资料再提醒我'),false);
});
