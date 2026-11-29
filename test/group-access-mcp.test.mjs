import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {workspaceForContext} from '../src/scoped-workspace.mjs';

test('running MCP service rechecks group skills, membership and resources before each tool call',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-mcp-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const dir of ['src','skills'])fs.cpSync(new URL('../'+dir,import.meta.url),path.join(root,dir),{recursive:true});
 fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'),'dir');fs.mkdirSync(path.join(root,'config'));fs.mkdirSync(path.join(root,'.private/apps'),{recursive:true});
 const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));
 c.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['member'],bots:[],skills:['weather','workspace-files','feishu-documents'],policy:{...c.policies.group,localFiles:true,documentRead:true,documentWrite:true,folderDocumentRead:true,folderDocumentWrite:true,allowedFolders:['root']}}];
 const configPath=path.join(root,'config/buddy.json');const save=()=>fs.writeFileSync(configPath,JSON.stringify(c));save();
 fs.writeFileSync(path.join(root,'.private/apps/main.env'),[['FEISHU_APP_ID','fake'],['FEISHU_APP_SECRET','fake']].map(x=>x.join('=')).join('\n')+'\n');
 fs.mkdirSync(path.join(root,'.private/main'));fs.writeFileSync(path.join(root,'.private/main/documents.json'),JSON.stringify({'group:group-ledger':{ledgerdoc:{title:'ledger'}}}));
 const workspace=workspaceForContext(root,{appId:'main',chatId:'group',chatType:'group'});fs.writeFileSync(path.join(workspace,'hello.txt'),'group data');
 const transport=new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/feishu-mcp.mjs')],env:{PATH:process.env.PATH,HOME:root,BUDDY_APP:'main',BUDDY_CHAT_ID:'group',BUDDY_CHAT_TYPE:'group',BUDDY_USER_ID:'member',BUDDY_SENDER_TYPE:'user',BUDDY_OWNER:'false'}});
 const client=new Client({name:'test',version:'1'});await client.connect(transport);t.after(()=>client.close());
 const call=(name,args)=>client.callTool({name,arguments:args});
 assert.equal((await call('read_local_file',{path:'hello.txt'})).isError,undefined);
 assert.equal((await call('read_skill',{name:'weather'})).isError,undefined);
 const tools=await client.listTools();assert.ok(tools.tools.some(x=>x.name==='list_folder_files'));assert.equal((await call('list_folder_files',{folder_token:'outside'})).isError,true);c.groupAccess[0].policy.folderDocumentRead=false;save();assert.equal((await call('list_folder_files',{folder_token:'root'})).isError,true);c.groupAccess[0].policy.folderDocumentWrite=false;save();assert.equal((await call('append_folder_document',{folder_token:'root',document:'doc',text:'x'})).isError,true);
 const ledger=await call('read_document',{document:'ledgerdoc'});assert.equal(ledger.isError,true);assert.match(ledger.content[0].text,/白名单/);
 c.groupAccess[0].skills=['weather'];save();assert.equal((await call('read_local_file',{path:'hello.txt'})).isError,true);
 c.groupAccess[0].skills=['weather','workspace-files'];c.groupAccess[0].policy.localFiles=false;save();assert.equal((await call('read_local_file',{path:'hello.txt'})).isError,true);
 c.groupAccess[0].policy.localFiles=true;c.groupAccess[0].members=[];save();assert.equal((await call('read_skill',{name:'weather'})).isError,true);
});
