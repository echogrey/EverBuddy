import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {useLocalPrivateRuntime,localPrivateThreadOptions} from '../src/personal-runtime.mjs';
import {createAgent} from '../src/agent.mjs';
import {validate} from '../src/config.mjs';

const owner={type:'user',owner:true,id:'owner'};
const settings=()=>JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));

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
 assert.equal(sdk.env,undefined);assert.equal(sdk.codexPathOverride,'codex');
 assert.ok(sdk.config.mcp_servers.everbuddy);assert.equal(sdk.config.features,undefined);
 assert.equal(threadOptions.workingDirectory,'/tmp');assert.equal(threadOptions.approvalPolicy,undefined);
 assert.equal(threadOptions.sandboxMode,undefined);assert.equal(threadOptions.webSearchMode,undefined);
 assert.match(prompt,/本机 Codex 工具、技能及权限遵循用户本地配置/);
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
