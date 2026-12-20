import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {inspectLegacyCutover,prepareLegacyCutover,verifyLegacyCutover} from '../scripts/prepare-legacy-cutover.mjs';

const main = `const lock=path.join(privateDir,'service.lock');if(fs.existsSync(lock)){const pid=Number(fs.readFileSync(lock));try{process.kill(pid,0);throw Error('Agent July 已运行');}catch(e){if(e.code!=='ESRCH')throw e;}}
fs.writeFileSync(lock,String(process.pid),{mode:0o600});process.on('exit',()=>{try{if(Number(fs.readFileSync(lock))===process.pid)fs.unlinkSync(lock);}catch{}});
const serial=(key,fn,signal)=>pool.run(key,fn,signal);
const ws=new lark.WSClient({
'im.message.receive_v1':data=>bot.accept(data),'card.action.trigger':data=>cards.handle(data)
});bot.quotaQueue.start();log('app_connected'
const scheduler=new Scheduler(
}});scheduler.start();
const center=startCenter({apps,scheduler,manageApp,brokerToken,`;
const center = `export function startCenter({apps,scheduler,manageApp,brokerToken,
    if(req.url==='/api/memory-query')`;
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-adapter-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const sourceRoot=path.join(root,'old');fs.mkdirSync(path.join(sourceRoot,'src'),{recursive:true});
 fs.writeFileSync(path.join(sourceRoot,'src/main.mjs'),main);fs.writeFileSync(path.join(sourceRoot,'src/center.mjs'),center);
 return {root,sourceRoot,destination:path.join(root,'stage'),expected:inspectLegacyCutover(sourceRoot)};
}
test('prepares and verifies a private draft without changing the source',t=>{
 const x=fixture(t);assert.equal(prepareLegacyCutover(x).productionChanged,false);
 assert.equal(verifyLegacyCutover(x.destination).verified,true);
 assert.equal(fs.readFileSync(path.join(x.sourceRoot,'src/main.mjs'),'utf8'),main);
 assert.match(fs.readFileSync(path.join(x.destination,'patched/main.mjs'),'utf8'),/cutover\.message/);
 assert.match(fs.readFileSync(path.join(x.destination,'patched/main.mjs'),'utf8'),/acquireServiceLock/);
 const manifest=JSON.parse(fs.readFileSync(path.join(x.destination,'manifest.json'),'utf8'));assert.equal(manifest.targetLock.legacyRoot,fs.realpathSync(x.sourceRoot));assert.equal(manifest.targetLock.expectedPatchedMain,manifest.files['patched/main.mjs']);
 assert.equal(fs.statSync(x.destination).mode&0o777,0o700);
 assert.equal(fs.statSync(path.join(x.destination,'manifest.json')).mode&0o777,0o600);
 assert.throws(()=>prepareLegacyCutover(x));
});
test('rejects changes to source or prepared files',t=>{
 const x=fixture(t);fs.appendFileSync(path.join(x.sourceRoot,'src/main.mjs'),'changed');
 assert.throws(()=>prepareLegacyCutover(x),/不一致/);assert.equal(fs.existsSync(x.destination),false);
 x.expected=inspectLegacyCutover(x.sourceRoot);prepareLegacyCutover(x);
 fs.appendFileSync(path.join(x.destination,'patched/center.mjs'),'changed');assert.throws(()=>verifyLegacyCutover(x.destination),/校验失败/);
});
test('rejects stale source after preparation and unrecognized source structure',t=>{
 const x=fixture(t);prepareLegacyCutover(x);fs.appendFileSync(path.join(x.sourceRoot,'src/center.mjs'),'changed');
 assert.throws(()=>verifyLegacyCutover(x.destination),/旧程序已变化/);
 fs.writeFileSync(path.join(x.sourceRoot,'src/main.mjs'),'unrecognized');x.expected=inspectLegacyCutover(x.sourceRoot);x.destination=path.join(x.root,'other');
 assert.throws(()=>prepareLegacyCutover(x),/结构不一致/);assert.equal(fs.existsSync(x.destination),false);
});
test('detects changes in non-entry source modules and rejects symlinks',t=>{
 const x=fixture(t),module=path.join(x.sourceRoot,'src/scheduler.mjs');fs.writeFileSync(module,'version one');
 assert.throws(()=>prepareLegacyCutover(x),/不一致/);x.expected=inspectLegacyCutover(x.sourceRoot);prepareLegacyCutover(x);
 fs.writeFileSync(module,'version two');assert.throws(()=>verifyLegacyCutover(x.destination),/旧程序已变化/);
 fs.symlinkSync(module,path.join(x.sourceRoot,'src/link.mjs'));assert.throws(()=>inspectLegacyCutover(x.sourceRoot),/不安全链接/);
});
test('a rewritten manifest cannot make a different adapter match the current implementation',t=>{
 const x=fixture(t);prepareLegacyCutover(x);const file=path.join(x.destination,'patched/main.mjs'),manifestFile=path.join(x.destination,'manifest.json');fs.appendFileSync(file,'changed');const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));manifest.files['patched/main.mjs']=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');manifest.targetLock.expectedPatchedMain=manifest.files['patched/main.mjs'];fs.writeFileSync(manifestFile,JSON.stringify(manifest));
 assert.throws(()=>verifyLegacyCutover(x.destination),/入口适配已变化/);
});
