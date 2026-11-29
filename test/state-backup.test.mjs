import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {backupState,verifyBackup,restoreBackup} from '../scripts/state-backup.mjs';
const fixture=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-backup-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const source=path.join(dir,'source');fs.mkdirSync(source);fs.mkdirSync(path.join(source,'config'));fs.mkdirSync(path.join(source,'.private'));fs.mkdirSync(path.join(source,'workspace'));fs.writeFileSync(path.join(source,'config/buddy.json'),'settings');fs.writeFileSync(path.join(source,'.private/memory.sqlite'),'memory');fs.writeFileSync(path.join(source,'workspace/note.txt'),'group material');return {dir,source}};
test('backup verifies and restores state to a new directory without touching the source',t=>{
 const {dir,source}=fixture(t);const backup=path.join(dir,'backup'),restored=path.join(dir,'restored');
 assert.equal(backupState(source,backup).files,3);assert.equal(verifyBackup(backup).files.length,3);assert.equal(restoreBackup(backup,restored).files,3);
 assert.equal(fs.readFileSync(path.join(restored,'.private/memory.sqlite'),'utf8'),'memory');assert.equal(fs.readFileSync(path.join(source,'workspace/note.txt'),'utf8'),'group material');
 assert.throws(()=>restoreBackup(backup,restored),/目标已存在/);assert.throws(()=>backupState(source,path.join(source,'backup')),/分开/);
});
test('tampering, unexpected files, links and active service stop verification',t=>{
 const {dir,source}=fixture(t);fs.writeFileSync(path.join(source,'.private/service.lock'),String(process.pid));assert.throws(()=>backupState(source,path.join(dir,'busy')),/服务仍在运行/);fs.unlinkSync(path.join(source,'.private/service.lock'));
 const backup=path.join(dir,'backup');backupState(source,backup);fs.writeFileSync(path.join(backup,'workspace/note.txt'),'changed');assert.throws(()=>verifyBackup(backup),/校验失败/);
 const other=path.join(dir,'other');backupState(source,other);fs.writeFileSync(path.join(other,'workspace/extra'),'extra');assert.throws(()=>verifyBackup(other),/清单外/);
 fs.symlinkSync(path.join(source,'workspace/note.txt'),path.join(source,'workspace/link'));assert.throws(()=>backupState(source,path.join(dir,'links')),/软链接/);
});
test('rejects malicious manifest paths before restoring',t=>{
 const {dir,source}=fixture(t);const backup=path.join(dir,'backup');backupState(source,backup);const file=path.join(backup,'everbuddy-backup-manifest.json');const m=JSON.parse(fs.readFileSync(file));m.files[0].path='../outside';fs.writeFileSync(file,JSON.stringify(m));assert.throws(()=>restoreBackup(backup,path.join(dir,'restored')),/清单无效/);assert.equal(fs.existsSync(path.join(dir,'restored')),false);
});
test('empty or incomplete installation cannot produce a valid backup',t=>{
 const {dir,source}=fixture(t);const empty=path.join(dir,'empty');fs.mkdirSync(empty);assert.throws(()=>backupState(empty,path.join(dir,'empty-backup')),/缺少安装配置或私有状态/);
 fs.unlinkSync(path.join(source,'.private/memory.sqlite'));assert.throws(()=>backupState(source,path.join(dir,'incomplete')),/缺少安装配置或私有状态/);
});
