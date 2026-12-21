import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {pathToFileURL} from 'node:url';

const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function stopped(root){const lock=path.join(root,'.private/service.lock');if(!fs.existsSync(lock))return;const pid=Number(fs.readFileSync(lock,'utf8').trim());if(!Number.isInteger(pid)||pid<2)throw Error('服务锁无效');try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return;throw Error('无法确认服务停止')}throw Error('服务仍在运行');}
export function inventoryArtifactFiles(root){const found=[];function walk(dir,rel=''){for(const e of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const next=rel?rel+'/'+e.name:e.name,full=path.join(dir,e.name),st=fs.lstatSync(full);if(st.isSymbolicLink())throw Error('附件目录不能含软链接');if(st.isDirectory())walk(full,next);else if(st.isFile()&&st.nlink===1)found.push(next);else throw Error('附件目录含硬链接或特殊文件');}}walk(root);return found;}
const inventory=inventoryArtifactFiles;
export function readArtifactFile(base,rel){const file=path.join(base,rel),real=fs.realpathSync(file);if(real!==file||!real.startsWith(base+path.sep))throw Error('附件路径不安全');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size>64*1024*1024)throw Error('附件无效或超过 64 MiB');const data=fs.readFileSync(fd),after=fs.fstatSync(fd);if(data.length!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||fs.realpathSync(file)!==file)throw Error('附件在读取期间变化');return data}finally{fs.closeSync(fd)}}
const readSafe=readArtifactFile;
export function artifactStageDestination(source,destination){
 const requested=path.resolve(destination);
 const parent=fs.realpathSync(path.dirname(requested));
 const target=path.join(parent,path.basename(requested));
 if(target===source||target.startsWith(source+path.sep)||source.startsWith(target+path.sep))throw Error('目标必须是独立的新目录');
 try{fs.lstatSync(target);throw Error('目标必须是独立的新目录');}
 catch(error){if(error.code!=='ENOENT')throw error;}
 return target;
}
export function migrateJulyArtifacts({sourceRoot,destination}){
 const source=fs.realpathSync(sourceRoot),raw=path.join(source,'artifacts');if(fs.lstatSync(raw).isSymbolicLink()||fs.realpathSync(raw)!==raw)throw Error('附件目录不安全');const dest=artifactStageDestination(source,destination);
 stopped(source);const files=inventory(raw);fs.mkdirSync(dest,{mode:0o700});const output=path.join(dest,'artifacts');fs.mkdirSync(output,{mode:0o700});const records=[];
 for(const file of files){stopped(source);const data=readSafe(raw,file),target=path.join(output,file);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});fs.writeFileSync(target,data,{flag:'wx',mode:0o600});if(digest(readSafe(raw,file))!==digest(data))throw Error('附件在迁移期间变化');records.push({path:file,size:data.length,sha256:digest(data)});}
 stopped(source);if(JSON.stringify(inventory(raw))!==JSON.stringify(files))throw Error('附件清单在迁移期间变化');for(const row of records)if(digest(readSafe(raw,row.path))!==row.sha256)throw Error('附件在迁移期间变化');const manifest={format:'everbuddy-artifacts-v1',files:records,consistency:'operator-stopped-source'};fs.writeFileSync(path.join(dest,'artifacts-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});return {files:records.length,bytes:records.reduce((n,x)=>n+x.size,0)};
}
export function verifyJulyArtifacts(directory){const base=fs.realpathSync(directory),manifest=JSON.parse(readSafe(base,'artifacts-manifest.json').toString('utf8')),artifacts=path.join(base,'artifacts');if(manifest.format!=='everbuddy-artifacts-v1'||!Array.isArray(manifest.files)||fs.realpathSync(artifacts)!==artifacts)throw Error('附件清单无效');const expected=manifest.files.map(x=>x.path);if(expected.some(x=>typeof x!=='string'||path.isAbsolute(x)||x.split('/').some(part=>!part||part==='.'||part==='..'))||JSON.stringify(inventory(artifacts))!==JSON.stringify(expected))throw Error('附件清单不匹配');for(const row of manifest.files){const data=readSafe(artifacts,row.path);if(data.length!==row.size||digest(data)!==row.sha256)throw Error('附件校验失败');}return {verified:true,files:expected.length};}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [op,a,b,...extra]=process.argv.slice(2);if(extra.length)throw Error('参数过多');if(op==='migrate'&&a&&b)console.log(JSON.stringify(migrateJulyArtifacts({sourceRoot:a,destination:b})));else if(op==='verify'&&a&&!b)console.log(JSON.stringify(verifyJulyArtifacts(a)));else throw Error('用法：migrate-july-artifacts.mjs migrate <已停止的源目录> <新暂存目录> | verify <暂存目录>');}
