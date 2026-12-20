import fs from 'node:fs';
import path from 'node:path';
import {readLegacyReviewCutover} from './legacy-review-cutover.mjs';

function readProtected(file,{optional=false}={}){
 let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)}catch(error){if(optional&&error.code==='ENOENT')return null;throw error}
 try{const a=fs.fstatSync(fd);if(!a.isFile()||a.nlink!==1||a.size>4096||(a.mode&0o077)!==0)throw Error('切换封存记录无效');const bytes=fs.readFileSync(fd),b=fs.fstatSync(fd);if(bytes.length!==a.size||a.size!==b.size||a.mtimeMs!==b.mtimeMs||a.ctimeMs!==b.ctimeMs)throw Error('切换封存记录正在变化');return JSON.parse(bytes)}finally{fs.closeSync(fd)}
}
function validPlan(value,format){return value?.format===format&&/^[a-f0-9]{32}$/.test(value.id||'')&&Array.isArray(value.apps)&&value.apps.length>0&&new Set(value.apps).size===value.apps.length&&value.apps.every(id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(id))}
export function readLegacyCutoverSeal(privateDir,plan,{optional=false}={}){
 const value=readProtected(path.join(privateDir,'cutover-sealed-'+plan.id+'.json'),{optional});if(value===null)return null;
 if(!validPlan(value,'everbuddy-legacy-seal-v1')||value.id!==plan.id||JSON.stringify(value.apps)!==JSON.stringify(plan.apps))throw Error('切换封存记录不匹配');return value;
}
export function assertLegacyCutoverSealed({legacyRoot,bufferDir,app}){
 const root=fs.realpathSync(legacyRoot),dir=path.join(root,'.private'),stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(dir)!==dir)throw Error('旧服务私有目录无效');
 const plan=readProtected(path.join(dir,'cutover-active.json'));if(!validPlan(plan,'everbuddy-legacy-cutover-v1')||plan.apps.length!==1||plan.apps[0]!==app)throw Error('旧切换范围不匹配');
 if(fs.realpathSync(bufferDir)!==path.join(dir,'cutover-'+plan.id))throw Error('切换缓冲与旧服务标记不匹配');
 readLegacyCutoverSeal(dir,plan);if(!readLegacyReviewCutover(path.join(dir,'group-reviews.json')).safeToArchiveOnly)throw Error('旧审核仍需处理，不能启动交接');return true;
}
