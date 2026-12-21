import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const inside=(base,value)=>value===base||value.startsWith(base+path.sep);
function read(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size>8*1024*1024)throw Error('旧程序文件无效');const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(bytes.length!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('旧程序文件正在变化');return bytes;}finally{fs.closeSync(fd)}
}
function sourceTree(dir){
 const entries=[];
 function walk(base,relative=''){
  const names=fs.readdirSync(base).sort();
  for(const name of names){const file=path.join(base,name),rel=relative?relative+'/'+name:name,stat=fs.lstatSync(file);
   if(stat.isSymbolicLink())throw Error('旧源码目录含不安全链接');
   if(stat.isDirectory()){entries.push(['dir',rel]);walk(file,rel);}
   else if(stat.isFile())entries.push(['file',rel,hash(read(file))]);
   else throw Error('旧源码目录含特殊文件');
  }
  if(JSON.stringify(names)!==JSON.stringify(fs.readdirSync(base).sort()))throw Error('旧源码目录正在变化');
 }
 walk(dir);return hash(JSON.stringify(entries));
}
function sources(root){
 const base=fs.realpathSync(root),src=path.join(base,'src');if(fs.realpathSync(src)!==src)throw Error('旧程序源码目录无效');
 return {base,main:read(path.join(src,'main.mjs')),center:read(path.join(src,'center.mjs')),tree:sourceTree(src)};
}
export function inspectLegacyCutover(sourceRoot){const x=sources(sourceRoot);return {main:hash(x.main),center:hash(x.center),tree:x.tree};}
function replaceOnce(text,before,after){if(text.split(before).length!==2)throw Error('旧程序入口与已验证结构不一致');return text.replace(before,after);}
function patchMain(source){
 let s="import {createLegacyCutoverController} from './legacy-cutover-controller.mjs';\nimport {acquireServiceLock} from './service-lock.mjs';\n"+source;
 const oldLock="const lock=path.join(privateDir,'service.lock');if(fs.existsSync(lock)){const pid=Number(fs.readFileSync(lock));try{process.kill(pid,0);throw Error('Agent July 已运行');}catch(e){if(e.code!=='ESRCH')throw e;}}\nfs.writeFileSync(lock,String(process.pid),{mode:0o600});process.on('exit',()=>{try{if(Number(fs.readFileSync(lock))===process.pid)fs.unlinkSync(lock);}catch{}});";
 s=replaceOnce(s,oldLock,"const releaseServiceLock=acquireServiceLock(path.join(privateDir,'service.lock'));process.on('exit',releaseServiceLock);");
 const serial='const serial=(key,fn,signal)=>pool.run(key,fn,signal);';s=replaceOnce(s,serial,serial+'let scheduler;const cutover=createLegacyCutoverController({privateDir,apps,pool,getScheduler:()=>scheduler,memoryTasks,memoryRequests,connecting,holdsLock:releaseServiceLock.assertHeld});');
 s=replaceOnce(s,'const ws=new lark.WSClient({','cutover.register(a.id,{message:data=>bot.accept(data),card:data=>cards.handle(data),claim:id=>store.claim(id)});\n const ws=new lark.WSClient({');
 s=replaceOnce(s,"'im.message.receive_v1':data=>bot.accept(data),'card.action.trigger':data=>cards.handle(data)","'im.message.receive_v1':data=>cutover.message(a.id,data),'card.action.trigger':data=>cutover.card(a.id,data)");
 s=replaceOnce(s,"});bot.quotaQueue.start();log('app_connected'","});if(!cutover.active)bot.quotaQueue.start();log('app_connected'");
 s=replaceOnce(s,'const scheduler=new Scheduler(','scheduler=new Scheduler(');
 s=replaceOnce(s,'}});scheduler.start();','}});if(cutover.active)cutover.confirmStartupStopped();else scheduler.start();');
 return replaceOnce(s,'const center=startCenter({apps,scheduler,manageApp,brokerToken,','const center=startCenter({apps,scheduler,manageApp,brokerToken,cutover,');
}
function patchCenter(source){
 let s=replaceOnce(source,'export function startCenter({apps,scheduler,manageApp,brokerToken,','export function startCenter({apps,scheduler,manageApp,brokerToken,cutover,');
 const anchor="    if(req.url==='/api/memory-query')";
 return replaceOnce(s,anchor,"    if(req.url==='/api/cutover'){if(value.action==='status')json(cutover.status());else if(value.action==='begin')json(cutover.begin());else if(value.action==='seal')json(cutover.seal());else if(value.action==='cancel')json(cutover.cancel());else if(value.action==='rollbackStatus')json(cutover.rollbackStatus());else if(value.action==='reconcileRollback')json(cutover.reconcileRollback(value));else if(value.action==='resolveRollback')json(cutover.resolveRollback(value));else if(value.action==='finishRollback')json(cutover.finishRollback(value));else throw Error('未知切换操作');return;}\n    if(cutover.active&&req.url.startsWith('/api/'))throw Error('服务正在切换，暂不可修改配置或启动任务');\n"+anchor);
}
export function prepareLegacyCutover({sourceRoot,destination,expected}){
 if(!path.isAbsolute(sourceRoot||'')||!path.isAbsolute(destination||'')||!expected||!['main','center','tree'].every(k=>/^[a-f0-9]{64}$/.test(expected[k]||'')))throw Error('旧程序准备参数无效');
 const x=sources(sourceRoot);if(hash(x.main)!==expected.main||hash(x.center)!==expected.center||x.tree!==expected.tree)throw Error('旧程序与已检查版本不一致');
 const requested=path.resolve(destination),parent=fs.realpathSync(path.dirname(requested)),dest=path.join(parent,path.basename(requested));if(inside(x.base,dest)||inside(dest,x.base))throw Error('准备目录必须独立');
 const files={'original/main.mjs':x.main,'original/center.mjs':x.center,'patched/main.mjs':Buffer.from(patchMain(x.main.toString('utf8'))),'patched/center.mjs':Buffer.from(patchCenter(x.center.toString('utf8'))),'patched/cutover-handoff.mjs':read(path.join(project,'src/cutover-handoff.mjs')),'patched/cutover-buffer.mjs':read(path.join(project,'src/cutover-buffer.mjs')),'patched/legacy-cutover-controller.mjs':read(path.join(project,'src/legacy-cutover-controller.mjs')),'patched/legacy-review-cutover.mjs':read(path.join(project,'src/legacy-review-cutover.mjs')),'patched/legacy-cutover-seal.mjs':read(path.join(project,'src/legacy-cutover-seal.mjs')),'patched/service-lock.mjs':read(path.join(project,'src/service-lock.mjs'))};
 fs.mkdirSync(dest,{mode:0o700});for(const sub of ['original','patched'])fs.mkdirSync(path.join(dest,sub),{mode:0o700});
 for(const [name,bytes] of Object.entries(files))fs.writeFileSync(path.join(dest,name),bytes,{flag:'wx',mode:0o600});
 const after=sources(sourceRoot);if(hash(after.main)!==expected.main||hash(after.center)!==expected.center||after.tree!==expected.tree)throw Error('旧程序在准备期间发生变化，草案不可使用');
 const manifest={format:'everbuddy-legacy-cutover-stage-v1',sourceRoot:x.base,sourceHashes:expected,files:Object.fromEntries(Object.entries(files).map(([name,bytes])=>[name,hash(bytes)])),targetLock:{legacyRoot:x.base,expectedPatchedMain:hash(files['patched/main.mjs'])}};
 fs.writeFileSync(path.join(dest,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});return {prepared:true,productionChanged:false,files:Object.keys(files).length};
}
export function verifyLegacyCutover(stage){
 const base=fs.realpathSync(stage),manifest=JSON.parse(read(path.join(base,'manifest.json')));if(manifest.format!=='everbuddy-legacy-cutover-stage-v1'||!manifest.files||!manifest.sourceHashes)throw Error('切换草案无效');
 const required=['original/main.mjs','original/center.mjs','patched/main.mjs','patched/center.mjs','patched/cutover-buffer.mjs','patched/cutover-handoff.mjs','patched/legacy-cutover-controller.mjs','patched/legacy-review-cutover.mjs','patched/legacy-cutover-seal.mjs','patched/service-lock.mjs'];if(JSON.stringify(Object.keys(manifest.files).sort())!==JSON.stringify([...required].sort()))throw Error('切换草案文件不完整');
 if(manifest.targetLock?.legacyRoot!==manifest.sourceRoot||manifest.targetLock?.expectedPatchedMain!==manifest.files['patched/main.mjs'])throw Error('目标共享锁配置不一致');
 for(const name of required)if(hash(read(path.join(base,name)))!==manifest.files[name])throw Error('切换草案校验失败');
 for(const name of ['cutover-buffer.mjs','cutover-handoff.mjs','legacy-cutover-controller.mjs','legacy-review-cutover.mjs','legacy-cutover-seal.mjs','service-lock.mjs'])if(manifest.files['patched/'+name]!==hash(read(path.join(project,'src',name))))throw Error('新版适配组件已变化，请重新准备');
 if(manifest.files['patched/main.mjs']!==hash(Buffer.from(patchMain(read(path.join(base,'original/main.mjs')).toString('utf8'))))||manifest.files['patched/center.mjs']!==hash(Buffer.from(patchCenter(read(path.join(base,'original/center.mjs')).toString('utf8')))))throw Error('切换入口适配已变化，请重新准备');
 const current=inspectLegacyCutover(manifest.sourceRoot);if(current.main!==manifest.sourceHashes.main||current.center!==manifest.sourceHashes.center||current.tree!==manifest.sourceHashes.tree)throw Error('旧程序已变化，请重新准备');
 return {verified:true,productionChanged:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const [action,a,b,...extra]=process.argv.slice(2);if(extra.length)throw Error('参数过多');
 if(action==='inspect'&&a&&!b)console.log(JSON.stringify(inspectLegacyCutover(a)));
 else if(action==='prepare'&&a&&b){const spec=JSON.parse(read(path.resolve(a)));console.log(JSON.stringify(prepareLegacyCutover({...spec,destination:path.resolve(b)})));}
 else if(action==='verify'&&a&&!b)console.log(JSON.stringify(verifyLegacyCutover(path.resolve(a))));
 else throw Error('用法：prepare-legacy-cutover.mjs inspect <旧目录> | prepare <输入 JSON> <新目录> | verify <草案目录>');
}
