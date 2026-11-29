import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {workspaceForContext} from '../src/scoped-workspace.mjs';
import {readLocalText,writeLocalText} from '../src/policy.mjs';
import {listFiles,searchFiles} from '../src/utility-tools.mjs';

test('each app and group has an isolated workspace, distinct from private workspace',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-group-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'workspace'));const p={localFiles:true,localFileWrite:true};
 const a=workspaceForContext(root,{appId:'app1',chatId:'group1',chatType:'group'});
 const b=workspaceForContext(root,{appId:'app1',chatId:'group2',chatType:'group'});
 const c=workspaceForContext(root,{appId:'app2',chatId:'group1',chatType:'group'});
 assert.notEqual(a,b);assert.notEqual(a,c);assert.equal(workspaceForContext(root,{appId:'app1',chatId:'group1',chatType:'group'}),a);
 assert.equal(workspaceForContext(root,{chatType:'p2p'}),path.join(root,'workspace'));
 writeLocalText(p,'group','a.txt','group1 private',a);
 assert.deepEqual(listFiles(p,'.','',b).files,[]);assert.equal(searchFiles(p,'private','.',b).matches.length,0);
 assert.throws(()=>readLocalText(p,path.relative(b,path.join(a,'a.txt')),b));
 assert.throws(()=>workspaceForContext(root,{appId:'app1',chatType:'group'}));
});
test('file operations reject symlinks and hardlinks even if located inside group workspace',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-link-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const base=workspaceForContext(root,{appId:'app',chatId:'group',chatType:'group'}),p={localFiles:true,localFileWrite:true};
 const outside=path.join(root,'secret');fs.writeFileSync(outside,'secret');fs.symlinkSync(outside,path.join(base,'sym'));fs.linkSync(outside,path.join(base,'hard'));
 for(const name of ['sym','hard']){assert.throws(()=>readLocalText(p,name,base));assert.throws(()=>writeLocalText(p,'group',name,'bad',base));}
 assert.equal(fs.readFileSync(outside,'utf8'),'secret');
});
