import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertLegacyCutoverSealed} from '../src/legacy-cutover-seal.mjs';

test('target requires the matching protected seal and rechecks old reviews', t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-seal-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'.private'),id='0123456789abcdef0123456789abcdef',bufferDir=path.join(dir,'cutover-'+id);fs.mkdirSync(bufferDir,{recursive:true,mode:0o700});
 const marker=path.join(dir,'cutover-active.json'),seal=path.join(dir,'cutover-sealed-'+id+'.json');
 const write=(file,value,mode=0o600)=>{fs.writeFileSync(file,JSON.stringify(value),{mode});fs.chmodSync(file,mode)};
 const plan={format:'everbuddy-legacy-cutover-v1',id,apps:['main']},record={format:'everbuddy-legacy-seal-v1',id,apps:['main']},args={legacyRoot:root,bufferDir,app:'main'};
 assert.throws(()=>assertLegacyCutoverSealed(args));write(marker,plan);assert.throws(()=>assertLegacyCutoverSealed(args));
 write(seal,{...record,apps:['other']});assert.throws(()=>assertLegacyCutoverSealed(args),/不匹配/);
 write(seal,record,0o644);assert.throws(()=>assertLegacyCutoverSealed(args),/无效/);
 write(seal,record);assert.equal(assertLegacyCutoverSealed(args),true);
 assert.throws(()=>assertLegacyCutoverSealed({...args,app:'other'}),/范围/);
 const other=path.join(dir,'other');fs.mkdirSync(other);assert.throws(()=>assertLegacyCutoverSealed({...args,bufferDir:other}),/缓冲/);
 write(path.join(dir,'group-reviews.json'),{draft:{state:'pending',createdAt:Date.now()}});assert.throws(()=>assertLegacyCutoverSealed(args),/旧审核/);
});
