import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';

// Preserve legacy records for manual reconciliation only. This archive is never
// loaded by the delivery queue and therefore cannot approve or send a draft.
function readChecked(file, maxSize) {
  const input = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let bytes;
  try {
    const before = fs.fstatSync(input);
    if (!before.isFile() || before.nlink !== 1 || before.size > maxSize) throw Error('审核文件不是安全的普通文件');
    bytes = fs.readFileSync(input);
    const after = fs.fstatSync(input);
    if (before.size !== bytes.length || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw Error('旧审核记录在读取期间发生变化');
  } finally { fs.closeSync(input); }
  return bytes;
}
function parseRecords(bytes) {
  const records = JSON.parse(bytes.toString('utf8'));
  if (!records || typeof records !== 'object' || Array.isArray(records) || Object.values(records).some(r => !r || typeof r !== 'object' || Array.isArray(r))) throw Error('旧审核记录结构无效');
  return records;
}
function summary(records) {
  const counts = {};
  for (const record of Object.values(records)) { const state = ['pending','preparing','sending','uncertain','sent','superseded','cancelled'].includes(record.state) ? record.state : 'unknown'; counts[state] = (counts[state] || 0) + 1; }
  return {records: Object.keys(records).length, states: counts, action: '仅供人工核对；不会发送或导入待执行队列'};
}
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
export function inspectLegacyReviewCutover(file,{now=Date.now()}={}){
 return assessLegacyReviewCutover(parseRecords(readChecked(file,10*1024*1024)),{now});
}
export function verifyLegacyReviewArchive(file) {
  const archive = JSON.parse(readChecked(file, 16 * 1024 * 1024).toString('utf8'));
  if (archive?.format !== 'everbuddy-legacy-review-archive-v1' || archive.action !== 'manual-reconciliation-only' || typeof archive.sourceBase64 !== 'string' || !/^[a-f0-9]{64}$/.test(archive.sourceSha256 || '')) throw Error('审核归档格式无效');
  const bytes = Buffer.from(archive.sourceBase64, 'base64');
  if (bytes.toString('base64') !== archive.sourceBase64 || crypto.createHash('sha256').update(bytes).digest('hex') !== archive.sourceSha256) throw Error('审核归档校验失败');
  return summary(parseRecords(bytes));
}
export function archiveLegacyReviews(source, destination) {
  const bytes = readChecked(source, 10 * 1024 * 1024), records = parseRecords(bytes);
  const output = {format: 'everbuddy-legacy-review-archive-v1', action: 'manual-reconciliation-only', sourceSha256: crypto.createHash('sha256').update(bytes).digest('hex'), sourceBase64: bytes.toString('base64')};
  const outputPath = path.resolve(destination);
  if (path.resolve(source) === outputPath) throw Error('不能覆盖来源');
  const parent = fs.realpathSync(path.dirname(outputPath));
  const out = fs.openSync(path.join(parent, path.basename(outputPath)), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(out, JSON.stringify(output, null, 2) + '\n'); fs.fsyncSync(out); } finally { fs.closeSync(out); }
  verifyLegacyReviewArchive(outputPath);
  return summary(records);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [source, destination, ...extra] = process.argv.slice(2);
  if (source === 'verify' && destination && !extra.length) { console.log(JSON.stringify(verifyLegacyReviewArchive(destination))); process.exit(0); }
  if (source === 'inspect-cutover' && destination && !extra.length) { console.log(JSON.stringify(inspectLegacyReviewCutover(destination))); process.exit(0); }
  if (!source || !destination || extra.length) throw Error('用法：node scripts/archive-legacy-reviews.mjs <旧审核记录> <新的私有归档文件>');
  console.log(JSON.stringify(archiveLegacyReviews(source, destination)));
}
