import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {useLocalPrivateRuntime,localPrivateThreadOptions,resolvePrivateCodexPath,backgroundServicePath,readPrivateContext} from '../src/personal-runtime.mjs';
import {createAgent} from '../src/agent.mjs';
import {validate} from '../src/config.mjs';

const owner={type:'user',owner:true,id:'owner'};
const settings=()=>JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));

test('private dated context uses message time and configured timezone, skipping only missing dated files',t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-dated-context-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.mkdirSync(path.join(dir,'2026-12'));fs.writeFileSync(path.join(dir,'2026-12','2026-12-01.md'),'today');fs.writeFileSync(path.join(dir,'fixed.md'),'fixed');const c=settings();c.privateRuntime.contextDateTimezone='Asia/Singapore';c.privateRuntime.contextFiles=[path.join(dir,'fixed.md'),path.join(dir,'{today_month}','{today}.md'),path.join(dir,'{yesterday_month}','{yesterday}.md')];validate(c);const out=readPrivateContext(c,{now:Date.parse('2026-11-30T16:05:00Z'),timeZone:'America/Los_Angeles'});assert.deepEqual(out.files.map(f=>f.content),['fixed','today']);fs.unlinkSync(path.join(dir,'fixed.md'));assert.throws(()=>readPrivateContext(c,{now:Date.parse('2026-11-30T16:05:00Z')}),/不可读/);c.privateRuntime.contextDateTimezone='invalid/timezone';assert.throws(()=>validate(c),/私聊运行配置无效/);});

test('local runtime applies only to authenticated owner live private requests',()=>{
 const config=settings();
 assert.equal(useLocalPrivateRuntime(config,{chatType:'p2p',sender:owner}),true);
 for(const o of [
  {chatType:'group',sender:owner},{chatType:'p2p',sender:{...owner,owner:false}},
  {chatType:'p2p',sender:{...owner,type:'bot'}},{chatType:'p2p',sender:owner,summaryMode:true},
  {chatType:'p2p',sender:owner,scheduledTask:true},{chatType:'p2p'}
 ]) assert.equal(useLocalPrivateRuntime(config,o),false);
 delete config.privateRuntime;
 assert.equal(useLocalPrivateRuntime(config,{chatType:'p2p',sender:owner}),false);
});

test('configuration rejects malformed modes and non-absolute working paths',()=>{
 const config=settings();validate(config);
 for(const value of [{mode:'local',workingDirectory:'relative'}, {mode:'other',workingDirectory:''}, {mode:'local'}, {mode:'local',workingDirectory:'',codexPath:'relative'}]){
  assert.throws(()=>validate({...config,privateRuntime:value}),/私聊运行配置无效/);
 }
 assert.equal(localPrivateThreadOptions(config).workingDirectory,os.homedir());
});

test('owner private request inherits local SDK settings and receives existing bridge tools',async()=>{
 const config=settings();config.privateRuntime.workingDirectory='/tmp';let sdk,threadOptions,prompt;
 const agent=createAgent('test','test-token',{
  loadSettings:()=>config,
  makeCodex:options=>{sdk=options;return {startThread:options=>{threadOptions=options;return {runStreamed:async input=>{prompt=input[0].text;return {events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()}}}}}},
  syncAuth:()=>{throw Error('local mode must not copy auth')}
 });
 assert.equal(await agent.run('hello',{chatType:'p2p',chatId:'local-test',sender:owner}),'ok');
 assert.equal(sdk.env,undefined);assert.ok(path.isAbsolute(sdk.codexPathOverride));
 assert.ok(sdk.config.mcp_servers.everbuddy);assert.equal(sdk.config.features,undefined);
 assert.equal(threadOptions.workingDirectory,'/tmp');assert.equal(threadOptions.approvalPolicy,undefined);
 assert.equal(threadOptions.sandboxMode,undefined);assert.equal(threadOptions.webSearchMode,undefined);
 assert.match(prompt,/本机 Codex 工具、技能及权限遵循用户本地配置/);
 assert.match(prompt,/read-feishu-wiki/);assert.match(prompt,/勿通过 shell 拼接用户文本/);assert.match(prompt,/只控制 EverBuddy 内置 MCP 文档工具/);
 const payload=JSON.parse(prompt);assert.equal(payload.bridgePermissions.localFiles,false);assert.match(payload.permissions.localCodex,/依照用户本机 Codex 配置/);assert.equal(payload.permissions.localFiles,undefined);
 assert.doesNotMatch(prompt,/禁止本地命令/);
});

test('group, summary and scheduled calls keep restricted SDK context',async()=>{
 const config=settings();const calls=[];
 const agent=createAgent('test','test-token',{
  loadSettings:()=>config,syncAuth:()=>{},
  makeCodex:options=>{calls.push(options);return {startThread:()=>({runStreamed:async()=>({events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()})})}}
 });
 for(const [index,o] of [{chatType:'group',sender:owner},{chatType:'p2p',sender:owner,summaryMode:true},{chatType:'p2p',sender:owner,scheduledTask:true}].entries())
  await agent.run('hello',{...o,chatId:'test-restricted-'+index});
 assert.equal(calls.length,3);
 for(const call of calls){assert.ok(call.env.CODEX_HOME.includes('.private/codex/'));assert.equal(call.config.features.shell_tool,false);assert.equal(call.config.features.skill_search,false)}
});

test('SDK launches the configured local Codex with inherited environment and no forced sandbox',async t=>{
 const path=await import('node:path');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-sdk-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const executable=path.join(dir,'codex-test');const capture=path.join(dir,'capture.json');
 fs.writeFileSync(executable,`#!/usr/bin/env node\nconst fs=require('node:fs');\nfs.writeFileSync(${JSON.stringify(capture)},JSON.stringify({argv:process.argv.slice(2),sentinel:process.env.EVERBUDDY_TEST_SENTINEL}));\nprocess.stdin.resume();process.stdin.on('end',()=>{\nfor(const e of [{type:'thread.started',thread_id:'local-stub-thread'},{type:'item.completed',item:{type:'agent_message',text:'ok'}},{type:'turn.completed',usage:{input_tokens:1,cached_input_tokens:0,output_tokens:1}}]) console.log(JSON.stringify(e));\n});\n`,{mode:0o700});
 const config=settings();config.privateRuntime={mode:'local',workingDirectory:dir,codexPath:executable};
 const previous=process.env.EVERBUDDY_TEST_SENTINEL;process.env.EVERBUDDY_TEST_SENTINEL='inherited';
 t.after(()=>{if(previous===undefined)delete process.env.EVERBUDDY_TEST_SENTINEL;else process.env.EVERBUDDY_TEST_SENTINEL=previous});
 const agent=createAgent('integration-test','fake-token',{loadSettings:()=>config,syncAuth:()=>{throw Error('unexpected auth copy')}});
 assert.equal(await agent.run('hello',{chatType:'p2p',chatId:'sdk-local-test',sender:owner}),'ok');
 const seen=JSON.parse(fs.readFileSync(capture,'utf8'));
 assert.equal(seen.sentinel,'inherited');assert.ok(seen.argv.includes('--cd'));assert.ok(seen.argv.includes(dir));
 assert.equal(seen.argv.includes('--sandbox'),false);assert.equal(seen.argv.some(x=>x.includes('approval_policy=')),false);
 assert.ok(seen.argv.some(x=>x.includes('mcp_servers.everbuddy')));
});

test('selected personal context is confined to paired owner private calls and changes restart the thread',async t=>{
 const path=await import('node:path');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-personal-context-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'context.md');fs.writeFileSync(file,'private sentinel one');const config=settings();config.privateRuntime.contextFiles=[file];validate(config);
 const prompts=[],methods=[];const run=async input=>{prompts.push(input[0].text);return {events:(async function*(){yield {type:'thread.started',thread_id:'context-thread'};yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()}};
 const agent=createAgent('context-test','token',{loadSettings:()=>config,syncAuth:()=>{},makeCodex:()=>({startThread:()=>{methods.push('start');return {runStreamed:run}},resumeThread:()=>{methods.push('resume');return {runStreamed:run}}})});
 const privateOptions={chatType:'p2p',chatId:'context-private',sender:owner,threadId:'context-thread'};
 await agent.run('hi',privateOptions);assert.match(prompts.at(-1),/private sentinel one/);
 await agent.run('hi',privateOptions);assert.equal(methods.at(-1),'resume');
 fs.writeFileSync(file,'private sentinel two');await agent.run('hi',privateOptions);assert.equal(methods.at(-1),'start');assert.match(prompts.at(-1),/private sentinel two/);
 for(const o of [{chatType:'group',chatId:'context-group',sender:owner},{chatType:'p2p',chatId:'context-summary',sender:owner,summaryMode:true},{chatType:'p2p',chatId:'context-scheduled',sender:owner,scheduledTask:true}]){await agent.run('hi',o);assert.doesNotMatch(prompts.at(-1),/private sentinel/)}
 fs.writeFileSync(path.join(dir,'2026-12-01.md'),'dated sentinel');config.privateRuntime.contextFiles.push(path.join(dir,'{today}.md'));config.privateRuntime.contextDateTimezone='Asia/Singapore';await agent.run('hi',{...privateOptions,messageCreatedAt:Date.parse('2026-11-30T16:05:00Z')});assert.match(prompts.at(-1),/dated sentinel/);assert.equal(JSON.parse(prompts.at(-1)).messageTime,'2026-11-30T16:05:00.000Z');assert.match(JSON.parse(prompts.at(-1)).timeRules,/messageTime/);await agent.run('hi',{chatType:'group',chatId:'context-group',sender:owner});assert.doesNotMatch(prompts.at(-1),/dated sentinel/);
 fs.unlinkSync(file);await assert.rejects(agent.run('hi',privateOptions),/上下文文件不可读/);
});
test('personal context configuration requires absolute paths and bounded lists',()=>{
 const c=settings();for(const value of [['relative'],['/tmp/a','/tmp/a'],Array(21).fill('/tmp/a'),[3]])assert.throws(()=>validate({...c,privateRuntime:{...c.privateRuntime,contextFiles:value}}),/私聊运行配置无效/);
});

test('group owner web search follows the group switch without granting host tools',async()=>{
 const c=settings();c.groupAccess=[{app:'test',chat:'group',membersMode:'owner',admins:[],members:[],bots:[],webSearchEnabled:true}];
 // Test app IDs need to be configured for full validation.
 c.apps.push({...c.apps[0],id:'test'});validate(c);const observed=[];
 const agent=createAgent('test','token',{loadSettings:()=>c,syncAuth:()=>{},makeCodex:sdk=>({startThread:opts=>{observed.push({sdk,opts});return {runStreamed:async()=>({events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()})}}})});
 const group={chatType:'group',chatId:'group',sender:owner};await agent.run('search',group);
 assert.equal(observed.at(-1).opts.webSearchMode,'live');assert.equal(observed.at(-1).sdk.config.features.shell_tool,false);assert.equal(observed.at(-1).sdk.config.features.code_mode,false);
 for(const options of [{...group,summaryMode:true},{...group,scheduledTask:true},{...group,sender:{...owner,owner:false}},{...group,chatId:'other'},{...group,sender:{...owner,type:'bot'}}]){await agent.run('hello',options);assert.equal(observed.at(-1).opts.webSearchMode,'disabled')}
 c.groupAccess[0].webSearchEnabled=false;await agent.run('search',group);assert.equal(observed.at(-1).opts.webSearchMode,'disabled');
});
test('owner private context is restored when a saved thread must be replaced',async()=>{const config=settings(),inputs=[];const agent=createAgent('restore-test','test-token',{loadSettings:()=>config,makeCodex:()=>({startThread:()=>({runStreamed:async input=>{inputs.push(input[0].text);return {events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()}}})})});let restored=0;await agent.run('current request',{chatType:'p2p',chatId:'restore-test',threadId:'old-thread',sender:owner,restorePrivateDay:async()=>{restored++;return 'DAY-SENTINEL'}});assert.equal(restored,1);assert.match(inputs[0],/DAY-SENTINEL/);});
test('daily history restore setting must be boolean',()=>{const c=settings();assert.throws(()=>validate({...c,privateRuntime:{...c.privateRuntime,restoreDailyHistory:'yes'}}),/私聊运行配置无效/);validate({...c,privateRuntime:{...c.privateRuntime,restoreDailyHistory:true}});});
test('daily private history callback is not invoked for group or scheduled calls',async()=>{const config=settings();let restores=0;const agent=createAgent('privacy-test','token',{loadSettings:()=>config,syncAuth:()=>{},makeCodex:()=>({startThread:()=>({runStreamed:async()=>({events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()})})})});for(const options of [{chatType:'group',sender:owner},{chatType:'p2p',sender:owner,scheduledTask:true}])await agent.run('hello',{...options,chatId:'privacy',threadId:'old',restorePrivateDay:async()=>{restores++;return 'private'}});assert.equal(restores,0);});
test('owner daily history is reloaded when the same local thread is compacted',async()=>{const crypto=await import('node:crypto'),config=settings(),inputs=[],id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';let marker=-1,restores=0;const events=async input=>{inputs.push(input[0].text);return {events:(async function*(){yield {type:'thread.started',thread_id:id};yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()}};const agent=createAgent('compaction-test','token',{loadSettings:()=>config,getCompactionState:()=>({fileId:'1',size:1000,marker}),makeCodex:()=>({startThread:()=>({runStreamed:events}),resumeThread:()=>({runStreamed:events})})});const opts={chatType:'p2p',chatId:crypto.randomUUID(),sender:owner,restorePrivateDay:async()=>{restores++;return 'RESTORED-DAY'}};await agent.run('first',opts);marker=500;await agent.run('second',{...opts,threadId:id});assert.equal(restores,1);assert.match(inputs[1],/RESTORED-DAY/);});
test('repeated compaction after daily recovery stops before an endless restore loop',async()=>{const crypto=await import('node:crypto'),config=settings(),id='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',markers=[-1,500,600,600,700,700];let restores=0;const run=async()=>({events:(async function*(){yield {type:'thread.started',thread_id:id};yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()});const agent=createAgent('compaction-loop','token',{loadSettings:()=>config,getCompactionState:()=>({fileId:'1',size:1000,marker:markers.shift()}),makeCodex:()=>({startThread:()=>({runStreamed:run}),resumeThread:()=>({runStreamed:run})})});const options={chatType:'p2p',chatId:crypto.randomUUID(),sender:owner,restorePrivateDay:async()=>{restores++;return 'day'}};await agent.run('first',options);await agent.run('second',{...options,threadId:id});await agent.run('third',{...options,threadId:id});await assert.rejects(agent.run('fourth',{...options,threadId:id}),/连续被压缩/);assert.equal(restores,2);});

test('personal CLI prefers explicit and user PATH before bundled fallback',async t=>{const path=await import('node:path');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-cli-path-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const bundled=path.join(dir,'bundled'),bin=path.join(dir,'bin');fs.mkdirSync(bin);fs.writeFileSync(bundled,'stub',{mode:0o700});const config=settings();assert.equal(resolvePrivateCodexPath(config,{envPath:'',bundledPath:bundled}),bundled);const exe=path.join(bin,process.platform==='win32'?'codex.cmd':'codex');fs.writeFileSync(exe,'stub',{mode:0o700});assert.equal(resolvePrivateCodexPath(config,{envPath:'relative'+path.delimiter+bin,bundledPath:bundled}),exe);config.privateRuntime.codexPath='/custom/codex';assert.equal(resolvePrivateCodexPath(config,{envPath:'',bundledPath:bundled}),'/custom/codex');delete config.privateRuntime.codexPath;assert.throws(()=>resolvePrivateCodexPath(config,{envPath:'',bundledPath:path.join(dir,'missing')}),/未找到本机 Codex/);});
test('background service preserves stable user command paths without transient or relative entries',()=>{const entries=backgroundServicePath('/user/bin::relative:/home/example/.codex/tmp/session:/user/bin','/home/example','/usr/bin/node').split(':');assert.ok(entries.includes('/user/bin'));assert.ok(entries.includes('/home/example/.local/bin'));assert.ok(entries.includes('/home/example/.npm-global/bin'));assert.equal(entries.filter(x=>x==='/user/bin').length,1);assert.ok(!entries.includes('relative'));assert.ok(!entries.some(x=>x.includes('/.codex/tmp/')));});
test('owner private agent falls back to the installed project CLI when PATH is empty',async t=>{const path=await import('node:path'),config=settings(),before=process.env.PATH;process.env.PATH='';t.after(()=>{if(before===undefined)delete process.env.PATH;else process.env.PATH=before});let selected;const agent=createAgent('fallback-test','token',{loadSettings:()=>config,makeCodex:o=>{selected=o.codexPathOverride;return {startThread:()=>({runStreamed:async()=>({events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'ok'}};yield {type:'turn.completed'}})()})})}}});assert.equal(await agent.run('hi',{chatType:'p2p',chatId:'private',sender:owner}),'ok');assert.equal(selected,path.join(path.resolve('.'),'node_modules/.bin/codex'));});

test('private archive directory must be empty or absolute',()=>{const config=settings();for(const value of ['relative','/tmp/invalid\npath',3])assert.throws(()=>validate({...config,privateRuntime:{...config.privateRuntime,directArchiveDirectory:value}}),/私聊运行配置无效/);validate({...config,privateRuntime:{...config.privateRuntime,directArchiveDirectory:'/tmp/archive'}});});
test('proactive schedules can omit weather but invalid configured weather still fails',()=>{const c=settings(),base={id:'proactive-no-weather',app:'main',chatId:'group',type:'proactive',prompt:'hello',cron:'0 12 * * 1-5',timezone:'Asia/Singapore',enabled:false};validate({...c,schedules:[...c.schedules,base]});assert.throws(()=>validate({...c,schedules:[...c.schedules,{...base,weather:{city:'bad'}}]}),/天气任务参数无效/);});
