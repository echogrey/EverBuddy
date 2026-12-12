import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {groupOwnerRuntime} from '../src/group-owner-runtime.mjs';import {createAgent} from '../src/agent.mjs';import {validate} from '../src/config.mjs';
const settings=()=>JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));const owner={type:'user',owner:true,id:'owner'};
test('host mode needs explicit group setting, paired human and dedicated existing directory',t=>{const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owner-host-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const dir=path.join(root,'one');fs.mkdirSync(dir);const c=settings();c.groupAccess=[{app:'main',chat:'group',membersMode:'owner',admins:[],members:[],bots:[],ownerRuntimeEnabled:true,ownerRuntimeDirectory:dir}];validate(c);const context={appId:'main',chatId:'group',chatType:'group',sender:owner};assert.equal(groupOwnerRuntime(c,context),dir);for(const change of [{chatType:'p2p'},{sender:{type:'user',owner:false}},{sender:{type:'bot',owner:true}},{scheduledTask:true},{summaryMode:true},{chatId:'other'}])assert.equal(groupOwnerRuntime(c,{...context,...change}),null);c.groupAccess.push({app:'main',chat:'other',membersMode:'owner',admins:[],members:[],bots:[],ownerRuntimeDirectory:dir});assert.throws(()=>groupOwnerRuntime(c,context),/重叠/);});
test('host commands route the answer to review and host permission revocation stops completion',async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owner-host-run-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'runtime'),workspace=path.join(root,'workspace');fs.mkdirSync(dir);fs.mkdirSync(workspace);
 const c=settings();c.timezone='Asia/Singapore';c.privateRuntime.timeZoneHistory=[{start:'2026-11-07T22:55:20Z',end:'2026-11-21T09:20:00Z',timezone:'America/Los_Angeles'}];c.groupAccess=[{app:'test',chat:'group',membersMode:'owner',admins:[],members:[],bots:[],ownerRuntimeEnabled:true,ownerRuntimeDirectory:dir,workspaceDirectory:workspace,mentionTargets:[{id:'ou_alice1',name:'Alice',aliases:['阿丽'],type:'user'}]}];
 let options,opts,prompt,revoke=false,waiting=false,safeTool=false;
 const makeCodex=o=>{
  options=o;
  return {startThread:x=>{
   opts=x;
   return {runStreamed:async(input)=>{prompt=JSON.parse(input[0].text);return {events:(async function*(){
    yield {type:'thread.started',thread_id:'previous-private-thread'};
    yield {type:'item.started',item:safeTool?{type:'mcp_tool_call',server:'buddy',tool:'get_weather',id:'1'}:{type:'command_execution',id:'1'}};
    if(revoke)c.groupAccess[0].ownerRuntimeEnabled=false;
    if(waiting)yield {type:'item.completed',item:{type:'mcp_tool_call',tool:'send_interactive_card',result:{content:[{type:'text',text:JSON.stringify({waiting_user:true})}]}}};
    yield {type:'item.completed',item:{type:'agent_message',text:'result'}};
    yield {type:'turn.completed'};
   })()}}};
  }};
 };
 const agent=createAgent('test','token',{loadSettings:()=>c,syncAuth:()=>{},makeCodex});const input={chatType:'group',chatId:'group',sender:owner,explicitMentionRefs:[{key:'@_user_2',name:'Alice',type:'user'}]};
 const r=await agent.run('task',{...input,threadId:'previous-private-thread',messageCreatedAt:Date.parse('2026-11-07T23:10:00Z')});assert.equal(prompt.ownerMessageTime,'2026-11-07T23:10:00.000Z');assert.equal(prompt.ownerMessageTimeZone,'America/Los_Angeles');assert.equal(prompt.timezone,'Asia/Singapore');assert.match(prompt.ownerTimeRules,/群时区/);assert.deepEqual(prompt.groupMentionNames,[{name:'Alice',aliases:['阿丽']}]);assert.deepEqual(prompt.groupMentionRefs,[{key:'@_user_2',name:'Alice',type:'user'}]);assert.match(prompt.groupMentionRules,/\[\[mention:/);assert.doesNotMatch(JSON.stringify(prompt.groupMentionNames),/ou_alice1/);assert.equal(r.ownerHostReview,true);assert.equal(r.text,'result');assert.equal(opts.workingDirectory,dir);assert.equal(opts.sandboxMode,'danger-full-access');assert.equal(options.config.mcp_servers.buddy.env.BUDDY_OWNER_HOST,'true');
 assert.equal((await agent.run('again',{...input,threadId:'previous-private-thread'})).ownerHostReview,true);
 waiting=true;assert.equal((await agent.run('private waiting',input)).ownerHostReview,true);waiting=false;safeTool=true;assert.equal(await agent.run('weather',input),'result');safeTool=false;
 revoke=true;await assert.rejects(agent.run('task',input),/授权已变化/);
});
test('host runtime MCP does not expose side-effect tools before review',async t=>{
 const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owner-host-tools-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const dir of ['src','skills'])fs.cpSync(new URL('../'+dir,import.meta.url),path.join(root,dir),{recursive:true});fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'),'dir');for(const dir of ['config','.private/apps','group'])fs.mkdirSync(path.join(root,dir),{recursive:true});
 const c=settings();c.groupAccess=[{app:'main',chat:'group',membersMode:'owner',admins:[],members:[],bots:[],ownerWorkspaceAccess:true,workspaceDirectory:path.join(root,'group')}];fs.writeFileSync(path.join(root,'config/buddy.json'),JSON.stringify(c));fs.writeFileSync(path.join(root,'.private/apps/main.env'),[['FEISHU_APP_ID','fake'],['FEISHU_APP_SECRET','fake']].map(x=>x.join('=')).join('\n')+'\n');
 const transport=new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/feishu-mcp.mjs')],env:{PATH:process.env.PATH,HOME:root,BUDDY_APP:'main',BUDDY_CHAT_ID:'group',BUDDY_CHAT_TYPE:'group',BUDDY_USER_ID:'owner',BUDDY_SENDER_TYPE:'user',BUDDY_OWNER:'true',BUDDY_OWNER_HOST:'true',BUDDY_MEMORY_CONTEXT:'ctx',BUDDY_BROKER_TOKEN:'token'}});const client=new Client({name:'test',version:'1'});await client.connect(transport);t.after(()=>client.close());
 const names=(await client.listTools()).tools.map(x=>x.name);assert.ok(names.includes('read_local_file'));assert.ok(names.includes('write_local_file'));assert.ok(names.includes('prepare_group_review'));assert.ok(names.includes('prepare_group_document_create_review'));assert.ok(names.includes('prepare_group_card_review'));assert.ok(names.includes('prepare_group_image_review'));assert.ok(names.includes('prepare_group_schedule_review'));for(const name of ['generate_and_send_image','send_interactive_card','mention_group','create_scheduled_task'])assert.ok(!names.includes(name),name);
});
