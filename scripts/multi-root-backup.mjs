import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';

const manifestFile='manifest.json';
const idOK=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(x);
const relativeOK=x=>typeof x==='string'&&x!==''&&!path.isAbsolute(x)&&!x.includes('\\')&&!x.split('/').some(p=>!p||p==='.'||p==='..');
const inside=(root,target)=>target===root||target.startsWith(root+path.sep);
function checkedDestination(name){const dest=path.resolve(name);if(fs.existsSync(dest))throw Error('目标已存在');return path.join(fs.realpathSync(path.dirname(dest)),path.basename(dest))}
function copyFile(src,dest,mode){
 const fd=fs.openSync(src,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);let out;
 try {const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1)throw Error('不支持特殊文件或硬链接');
  if(dest){fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});out=fs.openSync(dest,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,mode??(before.mode&0o700||0o600));}
  const hash=crypto.createHash('sha256'),buf=Buffer.allocUnsafe(1024*1024);let count=0,n;
  while((n=fs.readSync(fd,buf,0,buf.length,null))>0){hash.update(buf.subarray(0,n));count+=n;if(out!==undefined){let offset=0;while(offset<n)offset+=fs.writeSync(out,buf,offset,n-offset);}}
  const after=fs.fstatSync(fd);if(before.size!==count||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('文件在备份时发生变化');
  return {size:count,sha256:hash.digest('hex'),mode:mode??(before.mode&0o700||0o600)};
 }finally{if(out!==undefined)fs.closeSync(out);fs.closeSync(fd)}
}
function assertStopped(lock){if(!lock||!fs.existsSync(lock))return;const pid=Number(fs.readFileSync(lock,'utf8').trim());if(!Number.isInteger(pid)||pid<2)throw Error('运行锁无效');try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return;throw Error('无法确认服务停止')}throw Error('服务仍在运行')}
function walk(base,rel,visit){const p=rel?path.join(base,rel):base;const s=fs.lstatSync(p);if(rel)visit(rel,p,s);if(s.isDirectory()&&!s.isSymbolicLink())for(const x of fs.readdirSync(p).sort())walk(base,rel?rel+'/'+x:x,visit)}
function readManifest(base){const p=path.join(base,manifestFile),s=fs.lstatSync(p);if(!s.isFile()||s.nlink!==1||s.size>20*1024*1024)throw Error('备份清单无效');return JSON.parse(fs.readFileSync(p,'utf8'))}
export function backupRoots({roots,destination,excluded={},serviceLock,quiesced=false}){
 if(!quiesced)throw Error('必须先排空所有写入者并明确确认静止状态');
 const entries=Object.entries(roots||{});if(!entries.length||entries.some(([id])=>!idOK(id)))throw Error('来源名称无效');
 const canonicalLock=serviceLock&&fs.existsSync(serviceLock)?fs.realpathSync(serviceLock):serviceLock&&path.resolve(serviceLock);
 const sources=entries.map(([id,p])=>({id,base:fs.realpathSync(p)}));for(const s of sources)if(!fs.statSync(s.base).isDirectory())throw Error('来源必须是目录');
 for(const [i,a] of sources.entries())for(const b of sources.slice(i+1))if(inside(a.base,b.base)||inside(b.base,a.base))throw Error('来源目录不能重叠');
 for(const [id,items] of Object.entries(excluded)){if(!sources.some(x=>x.id===id)||!Array.isArray(items)||items.some(x=>!relativeOK(x)))throw Error('排除路径无效')}
 const dest=checkedDestination(destination);if(sources.some(s=>inside(s.base,dest)||inside(dest,s.base)))throw Error('目标目录必须独立');assertStopped(serviceLock);
 fs.mkdirSync(dest,{mode:0o700});const data=path.join(dest,'data');fs.mkdirSync(data,{mode:0o700});const files=[],links=[],directories=[];
 for(const source of sources){const ignore=excluded[source.id]||[];const excludedPath=p=>ignore.some(x=>p===x||p.startsWith(x+'/'));
  function scan(rel){if(rel&&excludedPath(rel))return;const sourcePath=rel?path.join(source.base,rel):source.base;if(canonicalLock&&sourcePath===canonicalLock)return;const st=fs.lstatSync(sourcePath);
   if(st.isSymbolicLink()){
    const resolved=fs.realpathSync(sourcePath);const target=sources.find(s=>inside(s.base,resolved));if(!target)throw Error('链接目标不属于已登记的来源');
    const targetPath=path.relative(target.base,resolved).split(path.sep).join('/');if(targetPath&&!relativeOK(targetPath))throw Error('链接目标无效');
    links.push({root:source.id,path:rel,targetRoot:target.id,targetPath});return;
   }
   if(st.isDirectory()){if(rel)directories.push({root:source.id,path:rel});for(const name of fs.readdirSync(sourcePath).sort())scan(rel?rel+'/'+name:name);return;}
   if(!rel||!st.isFile()||st.nlink!==1)throw Error('不支持特殊文件或硬链接');
   const info=copyFile(sourcePath,path.join(data,source.id,rel));files.push({root:source.id,path:rel,...info});
  }
  scan('');
 }
 assertStopped(serviceLock);if(!files.length)throw Error('备份没有文件');
 const manifest={format:'everbuddy-multi-root-v1',createdAt:new Date().toISOString(),consistency:'operator-quiesced',roots:sources.map(x=>x.id),excluded,files,links,directories};
 fs.writeFileSync(path.join(dest,manifestFile),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});return {files:files.length,links:links.length,directories:directories.length};
}
export function verifyRoots(backup){
 const base=fs.realpathSync(backup),m=readManifest(base);if(m.format!=='everbuddy-multi-root-v1'||!Array.isArray(m.roots)||!m.roots.length||m.roots.some(x=>!idOK(x))||new Set(m.roots).size!==m.roots.length||!Array.isArray(m.files)||!m.files.length||!Array.isArray(m.links)||!Array.isArray(m.directories))throw Error('备份清单无效');
 const dataRoot=path.join(base,'data');if(!fs.lstatSync(dataRoot).isDirectory()||fs.lstatSync(dataRoot).isSymbolicLink())throw Error('备份包含不安全文件');
 const seen=new Set();walk(dataRoot,'',(rel,p,s)=>{if(s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile()))throw Error('备份包含不安全文件');if(s.isFile())seen.add(rel)});
 const ids=new Set(m.roots),all=new Set(),files=new Set();function valid(e){if(!ids.has(e.root)||!relativeOK(e.path))throw Error('备份清单无效');const key=e.root+'/'+e.path;if(all.has(key))throw Error('备份清单重复');all.add(key);return key}
 for(const e of m.directories)valid(e);
 for(const e of m.links){valid(e);if(!ids.has(e.targetRoot)||!(e.targetPath===''||relativeOK(e.targetPath)))throw Error('链接目标无效')}
 for(const e of m.files){const key=valid(e);if(!Number.isSafeInteger(e.size)||e.size<0||!/^[a-f0-9]{64}$/.test(e.sha256)||!Number.isInteger(e.mode)||e.mode<0||e.mode>0o700)throw Error('备份清单无效');const actual=copyFile(path.join(base,'data',e.root,e.path));if(actual.size!==e.size||actual.sha256!==e.sha256)throw Error('备份内容校验失败');files.add(key)}
 if(seen.size!==files.size||[...seen].some(x=>!files.has(x)))throw Error('备份包含清单外文件');return m;
}
export function restoreRoots(backup,destination){
 const base=fs.realpathSync(backup),m=verifyRoots(base),dest=checkedDestination(destination);if(inside(base,dest)||inside(dest,base))throw Error('目标目录必须独立');
 fs.mkdirSync(dest,{mode:0o700});for(const id of m.roots)fs.mkdirSync(path.join(dest,id),{mode:0o700});
 for(const e of m.directories)fs.mkdirSync(path.join(dest,e.root,e.path),{recursive:true,mode:0o700});
 for(const e of m.files){const got=copyFile(path.join(base,'data',e.root,e.path),path.join(dest,e.root,e.path),e.mode);if(got.sha256!==e.sha256||got.size!==e.size)throw Error('备份在恢复期间发生变化')}
 for(const e of m.links){const link=path.join(dest,e.root,e.path),target=path.join(dest,e.targetRoot,e.targetPath);fs.mkdirSync(path.dirname(link),{recursive:true,mode:0o700});fs.symlinkSync(path.relative(path.dirname(link),target)||'.',link)}
 return {files:m.files.length,links:m.links.length,missingLinkTargets:m.links.filter(e=>!fs.existsSync(path.join(dest,e.root,e.path))).length,destination:dest};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [op,a,b]=process.argv.slice(2);let result;if(op==='backup'&&a&&!b)result=backupRoots(JSON.parse(fs.readFileSync(a,'utf8')));else if(op==='verify'&&a&&!b){const m=verifyRoots(a);result={files:m.files.length,links:m.links.length,verified:true}}else if(op==='restore'&&a&&b)result=restoreRoots(a,b);else throw Error('用法：multi-root-backup.mjs backup <配置 JSON> | verify <备份目录> | restore <备份目录> <新目录>');console.log(JSON.stringify(result))}
