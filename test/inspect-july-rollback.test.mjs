import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {backupState} from '../scripts/state-backup.mjs';
import {inspectJulyRollback} from '../scripts/inspect-july-rollback.mjs';
import {createCutoverBuffer} from '../src/cutover-buffer.mjs';
import {openCutoverHandoff} from '../src/cutover-handoff.mjs';

test('claims from normal traffic prevent a buffered redelivery from looking unprocessed',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'july-rollback-inspection-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const cutoverId='a'.repeat(32),app='main';
 const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
 function installation(name,seen){
  const dir=path.join(root,name);
  fs.mkdirSync(path.join(dir,'.private',app),{recursive:true,mode:0o700});
  fs.mkdirSync(path.join(dir,'config'));
  write(path.join(dir,'config/buddy.json'),{});
  write(path.join(dir,'.private',app,'state.json'),{seen});
  return dir;
 }
 const old=installation('old',{}),target=installation('target',{om_redelivered:1});
 const oldPrivate=path.join(old,'.private');
 write(path.join(oldPrivate,'cutover-active.json'),{format:'everbuddy-legacy-cutover-v1',id:cutoverId,apps:[app]});
 write(path.join(oldPrivate,'cutover-sealed-'+cutoverId+'.json'),{format:'everbuddy-legacy-seal-v1',id:cutoverId,apps:[app]});
 const bufferDir=path.join(oldPrivate,'cutover-'+cutoverId),buffer=createCutoverBuffer(bufferDir);
 for(const id of ['om_redelivered','om_waiting'])buffer.capture(app,{message:{message_id:id,chat_id:'oc_chat',content:'private body'},sender:{sender_id:{open_id:'ou_owner'}}});
 const journalDir=path.join(target,'.private','cutover-journal-'+cutoverId);
 fs.mkdirSync(journalDir,{mode:0o700});
 const journal=openCutoverHandoff({app,bufferDir,journalDir,authorize:()=>true});
 journal.markOpened();journal.markRollback();
 const legacyBackup=path.join(root,'old-backup'),targetBackup=path.join(root,'new-backup');
 backupState(old,legacyBackup);backupState(target,targetBackup);
 const report=inspectJulyRollback({legacyBackup,targetBackup,cutoverId,app});
 assert.equal(report.wasOpened,true);
 const byId=Object.fromEntries(report.messages.map(row=>[row.messageId,row]));
 assert.equal(byId.om_redelivered.state,'not_attempted');
 assert.equal(byId.om_redelivered.disposition,'hold_for_delivery_reconciliation');
 assert.equal(byId.om_waiting.disposition,'verify_unclaimed');
 assert.doesNotMatch(JSON.stringify(report),/private body|ou_owner/);
 write(path.join(targetBackup,'.private',app,'state.json'),{seen:{}});
 assert.throws(()=>inspectJulyRollback({legacyBackup,targetBackup,cutoverId,app}),/校验失败/);
});
