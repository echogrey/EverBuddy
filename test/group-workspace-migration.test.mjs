import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {previewMigration,applyMigration} from '../scripts/group-workspace-migration.mjs';import {workspaceForContext} from '../src/scoped-workspace.mjs';
function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-migrate-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const source=path.join(dir,'source'),appRoot=path.join(dir,'app');fs.mkdirSync(source);fs.mkdirSync(appRoot);fs.mkdirSync(path.join(source,'notes'));fs.writeFileSync(path.join(source,'notes/shared.md'),'group content');fs.writeFileSync(path.join(source,'personal.md'),'private');const settings={groupAccess:[{app:'main',chat:'group-a'},{app:'main',chat:'group-b'}]};return {dir,source,appRoot,settings};}
test('preview requires explicit group ownership and copies only approved files without touching source',t=>{
 const x=setup(t);const p=previewMigration({...x,assignments:[{source:'notes/shared.md',app:'main',chat:'group-a'}]});assert.deepEqual(p.unassigned,['personal.md']);assert.equal(fs.existsSync(path.join(x.appRoot,'.private')),false);
 assert.deepEqual(applyMigration({plan:p,settings:x.settings}),{copied:1,unassigned:1});const group=workspaceForContext(x.appRoot,{appId:'main',chatId:'group-a',chatType:'group'});
 assert.equal(fs.readFileSync(path.join(group,'notes/shared.md'),'utf8'),'group content');assert.equal(fs.readFileSync(path.join(x.source,'notes/shared.md'),'utf8'),'group content');assert.equal(fs.existsSync(path.join(group,'personal.md')),false);
 const other=workspaceForContext(x.appRoot,{appId:'main',chatId:'group-b',chatType:'group'});assert.equal(fs.existsSync(path.join(other,'notes/shared.md')),false);assert.throws(()=>applyMigration({plan:p,settings:x.settings}),/已存在/);
});
test('rejects changed files, unauthorized groups, traversal and active service before copying',t=>{
 const x=setup(t),a={source:'notes/shared.md',app:'main',chat:'group-a'};assert.throws(()=>previewMigration({...x,assignments:[{...a,chat:'unknown'}]}),/群身份/);assert.throws(()=>previewMigration({...x,assignments:[{...a,target:'../escape'}]}),/群身份/);
 const p=previewMigration({...x,assignments:[a]});fs.writeFileSync(path.join(x.source,a.source),'changed');assert.throws(()=>applyMigration({plan:p,settings:x.settings}),/发生变化/);assert.equal(fs.existsSync(path.join(x.appRoot,'.private')),false);
 fs.writeFileSync(path.join(x.source,a.source),'group content');fs.mkdirSync(path.join(x.appRoot,'.private'));fs.writeFileSync(path.join(x.appRoot,'.private/service.lock'),String(process.pid));assert.throws(()=>applyMigration({plan:p,settings:x.settings}),/服务仍在运行/);
});
test('rejects source links, hardlinks and destination symlink escapes',t=>{
 const x=setup(t),a={source:'notes/shared.md',app:'main',chat:'group-a'};fs.symlinkSync(path.join(x.source,'personal.md'),path.join(x.source,'link'));assert.throws(()=>previewMigration({...x,assignments:[a]}),/软链接/);fs.unlinkSync(path.join(x.source,'link'));fs.linkSync(path.join(x.source,'personal.md'),path.join(x.source,'hard'));assert.throws(()=>previewMigration({...x,assignments:[a]}),/硬链接/);fs.unlinkSync(path.join(x.source,'hard'));
 const p=previewMigration({...x,assignments:[a]});fs.symlinkSync(x.dir,path.join(x.appRoot,'.private'));assert.throws(()=>applyMigration({plan:p,settings:x.settings}),/目标目录不安全/);
});
test('permits sharing with multiple groups only when each target is explicitly listed',t=>{
 const x=setup(t),source='notes/shared.md';const p=previewMigration({...x,assignments:[{source,app:'main',chat:'group-a'},{source,app:'main',chat:'group-b'}]});assert.equal(p.items.length,2);assert.equal(applyMigration({plan:p,settings:x.settings}).copied,2);
 for(const chatId of ['group-a','group-b']){const dir=workspaceForContext(x.appRoot,{appId:'main',chatId,chatType:'group'});assert.equal(fs.readFileSync(path.join(dir,source),'utf8'),'group content')}
});
