import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {validate} from '../src/config.mjs';

test('handoff mode requires the shared lock, one app and disabled schedules',()=>{
 const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));for(const a of c.apps)a.enabled=false;c.apps[0].enabled=true;for(const j of c.schedules)j.enabled=false;
 c.legacyConsumerLock={legacyRoot:'/old',expectedPatchedMain:'a'.repeat(64)};c.cutoverTarget={app:c.apps[0].id,bufferDir:'/old/.private/cutover-0123456789abcdef0123456789abcdef',journalDir:'/new/.private/cutover-journal-0123456789abcdef0123456789abcdef'};assert.doesNotThrow(()=>validate(c));
 const missing=structuredClone(c);delete missing.legacyConsumerLock;assert.throws(()=>validate(missing),/共享锁/);
 const jobs=structuredClone(c);jobs.schedules[0].enabled=true;assert.throws(()=>validate(jobs),/禁用的任务/);
 const two=structuredClone(c);two.apps.push({...two.apps[0],id:'another'});assert.throws(()=>validate(two),/一个应用/);
});
