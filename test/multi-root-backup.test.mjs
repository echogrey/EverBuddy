import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {backupRoots,verifyRoots,restoreRoots} from '../scripts/multi-root-backup.mjs';
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-roots-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const app=path.join(dir,'app'),central=path.join(dir,'central');fs.mkdirSync(app);fs.mkdirSync(central);fs.mkdirSync(path.join(app,'node_modules'));fs.mkdirSync(path.join(central,'skills'));fs.writeFileSync(path.join(app,'data.json'),'state');fs.writeFileSync(path.join(app,'node_modules/pkg'),'dependency');fs.writeFileSync(path.join(central,'skills/skill.md'),'skill');fs.symlinkSync(path.join(central,'skills'),path.join(app,'skills'));fs.symlinkSync(path.join(app,'node_modules/pkg'),path.join(app,'dep-link'));return {dir,app,central,roots:{app,central}}}
test('multiple roots restore cross-root links without exposing original data or overwriting',t=>{
 const {dir,roots,app}=fixture(t),backup=path.join(dir,'backup'),dest=path.join(dir,'restored');
 assert.deepEqual(backupRoots({roots,destination:backup,excluded:{app:['node_modules']},quiesced:true}),{files:2,links:2,directories:1});
 assert.equal(verifyRoots(backup).files.length,2);assert.equal(restoreRoots(backup,dest).missingLinkTargets,1);
 assert.equal(fs.readFileSync(path.join(dest,'app/skills/skill.md'),'utf8'),'skill');assert.equal(fs.realpathSync(path.join(dest,'app/skills')),fs.realpathSync(path.join(dest,'central/skills')));
 assert.equal(fs.existsSync(path.join(dest,'app/dep-link')),false);assert.equal(fs.readFileSync(path.join(app,'data.json'),'utf8'),'state');assert.throws(()=>restoreRoots(backup,dest),/目标已存在/);
});
test('refuses active service, overlapping roots, unknown symlinks, and lack of quiescence',t=>{
 const {dir,roots,app}=fixture(t);const config={roots,destination:path.join(dir,'backup')};assert.throws(()=>backupRoots(config),/排空/);
 const lock=path.join(dir,'lock');fs.writeFileSync(lock,String(process.pid));assert.throws(()=>backupRoots({...config,serviceLock:lock,quiesced:true}),/运行/);
 assert.throws(()=>backupRoots({...config,roots:{app,nested:path.join(app,'node_modules')},quiesced:true}),/重叠/);
 fs.symlinkSync(dir,path.join(app,'escape'));assert.throws(()=>backupRoots({...config,quiesced:true}),/链接目标/);
});
test('detects tampering, unexpected files and malicious manifest paths',t=>{
 const {dir,roots}=fixture(t),backup=path.join(dir,'backup');backupRoots({roots,destination:backup,quiesced:true});
 fs.writeFileSync(path.join(backup,'data/app/data.json'),'changed');assert.throws(()=>verifyRoots(backup),/校验失败/);
 const backup2=path.join(dir,'backup2');backupRoots({roots,destination:backup2,quiesced:true});fs.writeFileSync(path.join(backup2,'data/app/extra'),'extra');assert.throws(()=>verifyRoots(backup2),/清单外/);
 const backup3=path.join(dir,'backup3');backupRoots({roots,destination:backup3,quiesced:true});const manifest=path.join(backup3,'manifest.json');const m=JSON.parse(fs.readFileSync(manifest));m.links[0].targetPath='../escape';fs.writeFileSync(manifest,JSON.stringify(m));assert.throws(()=>restoreRoots(backup3,path.join(dir,'bad-restore')),/链接目标/);
});

test('rejects symlink substitution in the backup data tree',t=>{
 const {dir,roots}=fixture(t),backup=path.join(dir,'backup');backupRoots({roots,destination:backup,quiesced:true});
 fs.renameSync(path.join(backup,'data'),path.join(backup,'real-data'));fs.symlinkSync(path.join(backup,'real-data'),path.join(backup,'data'));
 assert.throws(()=>verifyRoots(backup),/不安全/);
});

test('does not restore a stale service lock',t=>{
 const {dir,roots,app}=fixture(t),lock=path.join(app,'service.lock');fs.writeFileSync(lock,'99999999');const backup=path.join(dir,'backup'),dest=path.join(dir,'restore');
 backupRoots({roots,destination:backup,serviceLock:lock,quiesced:true});restoreRoots(backup,dest);assert.equal(fs.existsSync(path.join(dest,'app/service.lock')),false);
});
