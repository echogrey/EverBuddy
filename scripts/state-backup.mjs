import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {root as defaultRoot} from '../src/config.mjs';

const manifestName='everbuddy-backup-manifest.json';
const roots=['config/buddy.json','.private','workspace','artifacts','logs'];
function inside(base,target){return target===base||target.startsWith(base+path.sep)}
function scanFile(file,destination,modeOverride){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);let out;
 try{
  const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1)throw Error('备份中不支持特殊文件或硬链接');
  const mode=modeOverride??(before.mode&0o700||0o600),digest=crypto.createHash('sha256');let size=0;
  if(destination){fs.mkdirSync(path.dirname(destination),{recursive:true,mode:0o700});out=fs.openSync(destination,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,mode)}
  const chunk=Buffer.allocUnsafe(1024*1024);let n;
  while((n=fs.readSync(fd,chunk,0,chunk.length,null))>0){size+=n;digest.update(chunk.subarray(0,n));if(out!==undefined){let off=0;while(off<n)off+=fs.writeSync(out,chunk,off,n-off)}}
  const after=fs.fstatSync(fd);if(before.size!==size||before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('文件在备份期间发生变化');
  return {size,sha256:digest.digest('hex'),mode};
 }finally{if(out!==undefined)fs.closeSync(out);fs.closeSync(fd)}
}
function readManifest(file){
 const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4*1024*1024)throw Error('备份清单无效');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{return JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}
}
function walk(base,relative,fn){
 const file=path.join(base,relative);let st;try{st=fs.lstatSync(file)}catch(e){if(e.code==='ENOENT')return;throw e}
 if(st.isSymbolicLink())throw Error('备份中不支持软链接：'+relative);
 if(st.isDirectory()){for(const name of fs.readdirSync(file).sort())walk(base,path.posix.join(relative,name),fn);return}
 if(!st.isFile()||st.nlink!==1)throw Error('备份中不支持特殊文件或硬链接：'+relative);
 fn(relative,file);
}
function stopped(directory){
 const lock=path.join(directory,'.private/service.lock');if(!fs.existsSync(lock))return;
 const raw=fs.readFileSync(lock,'utf8').trim();if(!/^\d+$/.test(raw)||Number(raw)<2)throw Error('运行锁格式异常，请先确认服务已停止');
 try{process.kill(Number(raw),0)}catch(e){if(e.code==='ESRCH')return;throw Error('无法确认服务已停止')}
 throw Error('服务仍在运行，请先停止服务后备份');
}
function emptyNewDestination(destination){
 const result=path.resolve(destination);if(fs.existsSync(result))throw Error('目标已存在，请选择新目录');
 const parent=fs.realpathSync(path.dirname(result));return path.join(parent,path.basename(result));
}
function createRoot(directory){fs.mkdirSync(directory,{recursive:false,mode:0o700});fs.chmodSync(directory,0o700)}
function safeRelative(name){return typeof name==='string'&&name.length>0&&!path.isAbsolute(name)&&!name.includes('\\')&&!name.split('/').some(x=>!x||x==='.'||x==='..')}
export function backupState(source,destination){
 const src=fs.realpathSync(source),dest=emptyNewDestination(destination);if(inside(src,dest)||inside(dest,src))throw Error('备份目录必须与运行目录分开');
 const state=path.join(src,'.private'),configuration=path.join(src,'config/buddy.json');
 if(!fs.existsSync(configuration)||!fs.existsSync(state)||!fs.lstatSync(state).isDirectory()||fs.lstatSync(state).isSymbolicLink())throw Error('缺少安装配置或私有状态目录');
 stopped(src);createRoot(dest);const files=[];
 for(const item of roots)walk(src,item,(relative,file)=>{
  if(relative==='.private/service.lock'||relative.startsWith('artifacts/releases/'))return;
  const metadata=scanFile(file,path.join(dest,relative));files.push({path:relative,...metadata});
 });
 stopped(src);
 if(!files.some(x=>x.path==='config/buddy.json')||!files.some(x=>x.path.startsWith('.private/')))throw Error('备份缺少安装配置或私有状态，未生成有效清单');
 fs.writeFileSync(path.join(dest,manifestName),JSON.stringify({formatVersion:1,createdAt:new Date().toISOString(),files},null,2)+'\n',{flag:'wx',mode:0o600});
 return {destination:dest,files:files.length};
}
export function verifyBackup(directory){
 const base=fs.realpathSync(directory),manifest=readManifest(path.join(base,manifestName));
 if(manifest.formatVersion!==1||!Array.isArray(manifest.files))throw Error('备份清单版本无效');
 const actual=[];for(const item of roots)walk(base,item,r=>actual.push(r));
 const expected=new Set();for(const entry of manifest.files){
  if(!safeRelative(entry.path)||!roots.some(r=>entry.path===r||entry.path.startsWith(r+'/'))||expected.has(entry.path)||!Number.isSafeInteger(entry.size)||entry.size<0||!/^[a-f0-9]{64}$/.test(entry.sha256)||!Number.isInteger(entry.mode)||entry.mode<0||entry.mode>0o700)throw Error('备份清单无效');
  expected.add(entry.path);const actual=scanFile(path.join(base,entry.path));if(actual.size!==entry.size||actual.sha256!==entry.sha256)throw Error('备份内容校验失败：'+entry.path);
 }
 if(!expected.has('config/buddy.json')||![...expected].some(x=>x.startsWith('.private/')))throw Error('备份缺少安装配置或私有状态');
 if(actual.length!==expected.size||actual.some(x=>!expected.has(x)))throw Error('备份包含清单外文件');
 return manifest;
}
export function restoreBackup(backup,destination){
 const base=fs.realpathSync(backup),manifest=verifyBackup(base),dest=emptyNewDestination(destination);if(inside(base,dest)||inside(dest,base))throw Error('恢复目录必须与备份分开');
 createRoot(dest);for(const entry of manifest.files){const actual=scanFile(path.join(base,entry.path),path.join(dest,entry.path),entry.mode);if(actual.size!==entry.size||actual.sha256!==entry.sha256)throw Error('备份在恢复期间发生变化')}
 return {destination:dest,files:manifest.files.length};
}
function backupArea(file){
 if(file==='config/buddy.json')return 'configuration';
 if(/^\.private\/(?:scheduler\.json|companionship\.sqlite)(?:-|$)/.test(file))return 'schedulesAndProactive';
 if(/^\.private\/(?:slo-memory\.sqlite(?:-|$)|memory\.json$)/.test(file))return 'memory';
 if(/^\.private\/[^/]+\/state\.json$/.test(file))return 'applicationState';
 if(/^\.private\/(?:group-reviews\.json|group-media-journal\.json|group-image-receipts\.json)$/.test(file))return 'legacyDeliveryAndReviews';
 if(/^\.private\/cutover-/.test(file))return 'cutover';
 if(file.startsWith('.private/'))return 'otherPrivateState';
 return file.split('/')[0];
}

export function compareBackups(before,after){
 const earlierRoot=fs.realpathSync(before),laterRoot=fs.realpathSync(after);
 if(inside(earlierRoot,laterRoot)||inside(laterRoot,earlierRoot))throw Error('请指定两个独立备份');
 const earlier=verifyBackup(earlierRoot),later=verifyBackup(laterRoot);
 const oldFiles=new Map(earlier.files.map(file=>[file.path,file]));
 const newFiles=new Map(later.files.map(file=>[file.path,file]));
 const areas={};
 for(const file of new Set([...oldFiles.keys(),...newFiles.keys()])){
  const old=oldFiles.get(file),current=newFiles.get(file);
  if(old&&current&&old.sha256===current.sha256&&old.size===current.size&&old.mode===current.mode)continue;
  const counts=areas[backupArea(file)]??={added:0,removed:0,changed:0};
  if(!old)counts.added++;
  else if(!current)counts.removed++;
  else counts.changed++;
 }
 return {areas};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const [action,first,second,...extra]=process.argv.slice(2);let result;
 if(extra.length)throw Error('参数过多');
 if(action==='backup'&&first&&!second)result=backupState(defaultRoot,first);
 else if(action==='verify'&&first&&!second){const manifest=verifyBackup(first);result={files:manifest.files.length,verified:true}}
 else if(action==='restore'&&first&&second)result=restoreBackup(first,second);
 else if(action==='compare'&&first&&second)result=compareBackups(first,second);
 else throw Error('用法：node scripts/state-backup.mjs backup <新目录> | verify <备份目录> | restore <备份目录> <新目录> | compare <试运行前备份> <试运行后备份>');
 console.log(JSON.stringify(result));
}
