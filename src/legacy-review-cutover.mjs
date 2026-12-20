import fs from 'node:fs';

// Old pending drafts expire after 24 hours. Preparing/sending/uncertain or
// unrecognized records still need reconciliation even when they are old.
export function assessLegacyReviewCutover(records,{now=Date.now()}={}) {
 if(!records||typeof records!=='object'||Array.isArray(records)||!Number.isSafeInteger(now)||now<0)throw Error('旧审核记录或时间无效');
 const counts={activePending:0,expiredPending:0,unconfirmed:0,unknown:0};
 for(const r of Object.values(records)){
  if(!r||typeof r!=='object'||Array.isArray(r)){counts.unknown++;continue}
  if(r.state==='pending'){
   if(!Number.isSafeInteger(r.createdAt)||r.createdAt<0){counts.unknown++;continue}
   if(now-r.createdAt<=86400000)counts.activePending++;else counts.expiredPending++;
  }else if(['preparing','sending','uncertain'].includes(r.state))counts.unconfirmed++;
  else if(!['sent','superseded','cancelled'].includes(r.state))counts.unknown++;
 }
 return {...counts,safeToArchiveOnly:counts.activePending===0&&counts.unconfirmed===0&&counts.unknown===0};
}
export function readLegacyReviewCutover(file,{now=Date.now()}={}){
 let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)}catch(error){if(error.code==='ENOENT')return assessLegacyReviewCutover({},{now});throw error}
 try{const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size>10*1024*1024)throw Error('旧审核文件无效');const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(bytes.length!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('旧审核文件正在变化');return assessLegacyReviewCutover(JSON.parse(bytes),{now})}finally{fs.closeSync(fd)}
}
