import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {acquireLegacyConsumerLock} from '../src/legacy-consumer-lock.mjs';
import {acquireServiceLock} from '../src/service-lock.mjs';

function fixture(t){const legacyRoot=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'legacy-lease-')));t.after(()=>fs.rmSync(legacyRoot,{recursive:true,force:true}));for(const dir of ['src','.private'])fs.mkdirSync(path.join(legacyRoot,dir),{mode:0o700});fs.copyFileSync(new URL('../src/service-lock.mjs',import.meta.url),path.join(legacyRoot,'src/service-lock.mjs'));const main=path.join(legacyRoot,'src/main.mjs');fs.writeFileSync(main,'reviewed adapted legacy entry');const expectedPatchedMain=crypto.createHash('sha256').update(fs.readFileSync(main)).digest('hex');return {legacyRoot,expectedPatchedMain,main,lock:path.join(legacyRoot,'.private/service.lock')}}
test('new and adapted old services cannot hold the same lock concurrently',t=>{
 const f=fixture(t),release=acquireLegacyConsumerLock(f);t.after(release);assert.throws(()=>acquireServiceLock(f.lock),/服务锁已存在/);release();const oldRelease=acquireServiceLock(f.lock);assert.throws(()=>acquireLegacyConsumerLock(f),/服务锁已存在/);oldRelease();
});
test('changed, unreviewed or linked legacy entry prevents lock acquisition',t=>{
 const f=fixture(t);fs.writeFileSync(f.main,'changed');assert.throws(()=>acquireLegacyConsumerLock(f),/不一致/);assert.equal(fs.existsSync(f.lock),false);
 fs.unlinkSync(f.main);fs.symlinkSync('/dev/null',f.main);assert.throws(()=>acquireLegacyConsumerLock(f));assert.equal(fs.existsSync(f.lock),false);
});
test('a mismatched old lock implementation cannot claim shared exclusion',t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.legacyRoot,'src/service-lock.mjs'),'not an exclusive lock');
 assert.throws(()=>acquireLegacyConsumerLock(f),/锁模块/);assert.equal(fs.existsSync(f.lock),false);
});
