import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {verifyBackup} from './state-backup.mjs';
import {assertLegacyCutoverSealed} from '../src/legacy-cutover-seal.mjs';
import {openCutoverHandoff} from '../src/cutover-handoff.mjs';

function verifiedClaims(root,backup,app){
 const relative=`.private/${app}/state.json`;
 const entry=backup.files.find(file=>file.path===relative);
 if(!entry||entry.size>50*1024*1024)throw Error('应用状态缺失或过大');
 const bytes=fs.readFileSync(path.join(root,relative),{flag:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK});
 if(bytes.length!==entry.size||createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw Error('应用状态与备份不一致');
 const seen=JSON.parse(bytes)?.seen;
 if(!seen||typeof seen!=='object'||Array.isArray(seen))throw Error('消息认领记录无效');
 return seen;
}

export function inspectJulyRollback({legacyBackup,targetBackup,cutoverId,app='main'}){
 if(!/^[a-f0-9]{32}$/.test(cutoverId||'')||!/^[A-Za-z0-9_-]{1,80}$/.test(app))throw Error('切换编号或应用无效');
 const legacyRoot=fs.realpathSync(legacyBackup),targetRoot=fs.realpathSync(targetBackup);
 if(legacyRoot===targetRoot||legacyRoot.startsWith(targetRoot+path.sep)||targetRoot.startsWith(legacyRoot+path.sep))throw Error('须提供两处独立的停写备份');
 const oldBackup=verifyBackup(legacyRoot),newBackup=verifyBackup(targetRoot);
 const bufferDir=path.join(legacyRoot,'.private','cutover-'+cutoverId);
 const journalDir=path.join(targetRoot,'.private','cutover-journal-'+cutoverId);
 assertLegacyCutoverSealed({legacyRoot,bufferDir,app});
 const journal=openCutoverHandoff({bufferDir,journalDir,app,authorize:()=>false});
 if(!journal.isRollingBack())throw Error('新版备份没有回退关门记录');
 const wasOpened=journal.wasOpened();
 const oldClaims=verifiedClaims(legacyRoot,oldBackup,app),newClaims=verifiedClaims(targetRoot,newBackup,app);
 const messages=journal.inspect().map(row=>{
  const legacyClaimed=Object.hasOwn(oldClaims,row.messageId),targetClaimed=Object.hasOwn(newClaims,row.messageId);
  let disposition='verify_unclaimed';
  if(row.state==='resolved')disposition='verify_recorded_resolution';
  else if(legacyClaimed||targetClaimed||row.state!=='not_attempted')disposition='hold_for_delivery_reconciliation';
  return {...row,legacyClaimed,targetClaimed,disposition};
 });
 return {wasOpened,messages};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const [legacyBackup,targetBackup,cutoverId,app,...extra]=process.argv.slice(2);
 if(!legacyBackup||!targetBackup||!cutoverId||extra.length)throw Error('用法：inspect-july-rollback.mjs <旧版停写备份> <新版停写备份> <切换编号> [应用]');
 console.log(JSON.stringify(inspectJulyRollback({legacyBackup,targetBackup,cutoverId,app}),null,2));
}
