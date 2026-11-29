import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {stringify} from 'yaml';
import {previewLegacyGroups,applyLegacyGroups} from '../scripts/legacy-group-import.mjs';
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-legacy-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const legacyRoot=path.join(root,'legacy'),appRoot=path.join(root,'app');fs.mkdirSync(path.join(legacyRoot,'policies/groups'),{recursive:true});fs.mkdirSync(path.join(legacyRoot,'runtimes/example'),{recursive:true});fs.mkdirSync(appRoot);const workspace=path.join(legacyRoot,'runtimes/example');fs.writeFileSync(path.join(workspace,'MEMORY.md'),'group only');const directory={identities:{owner:{feishuOpenId:'owner'},member:{feishuOpenId:'member'},bot:{feishuOpenId:'bot',kind:'bot'}},groupBindings:{example:{channel:'feishu',groupId:'group',ownerIdentityRef:'owner',workspace}},groupPeople:{example:['member','bot']}};const policy={group:{id:'group',slug:'example'},roles:{owner:{identityRef:'owner'},member:{canTrigger:true}},people:['member','bot'],skillGrants:{member:['legacy-summary']}};fs.writeFileSync(path.join(legacyRoot,'policies/identities.json'),JSON.stringify(directory));fs.writeFileSync(path.join(legacyRoot,'policies/groups/example.yaml'),stringify(policy));const settings=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));return {root,legacyRoot,appRoot,settings,directory,policy,pairedUsers:['owner'],app:'main',groups:['example']};}
test('previews scoped identities, denies unreviewed resources and requires explicit skill mapping',t=>{
 const x=fixture(t),plan=previewLegacyGroups(x),g=plan.result[0].group;assert.deepEqual(g.members,['member']);assert.deepEqual(g.bots,['bot']);assert.equal(g.membersMode,'allowlist');assert.equal(g.contextFiles.length,1);assert.equal(g.policy.documentRead,false);assert.deepEqual(g.policy.allowedDocuments,[]);assert.deepEqual(plan.result[0].missingSkillMappings,['legacy-summary']);
 assert.throws(()=>applyLegacyGroups({plan,settings:x.settings,pairedUsers:x.pairedUsers,root:x.appRoot,save:()=>{throw Error('must not save')}}),/未映射技能/);
 const ready=previewLegacyGroups({...x,skillMap:{'legacy-summary':[]}});let saved;assert.deepEqual(applyLegacyGroups({plan:ready,settings:x.settings,pairedUsers:x.pairedUsers,root:x.appRoot,save:c=>saved=c}),{groups:1});assert.equal(saved.groupAccess.length,1);assert.deepEqual(x.settings.groupAccess,[]);
});
test('rejects changed policies, mismatched owner, existing groups and running service',t=>{
 const x=fixture(t),plan=previewLegacyGroups({...x,skillMap:{'legacy-summary':[]}});assert.throws(()=>previewLegacyGroups({...x,pairedUsers:['other']}),/未与目标应用配对/);
 assert.throws(()=>previewLegacyGroups({...x,settings:{...x.settings,groupAccess:[plan.result[0].group]}}),/已有配置/);
 fs.mkdirSync(path.join(x.appRoot,'.private'));fs.writeFileSync(path.join(x.appRoot,'.private/service.lock'),String(process.pid));assert.throws(()=>applyLegacyGroups({plan,settings:x.settings,pairedUsers:x.pairedUsers,root:x.appRoot,save:()=>{}}),/服务仍在运行/);fs.unlinkSync(path.join(x.appRoot,'.private/service.lock'));
 fs.appendFileSync(path.join(x.legacyRoot,'policies/groups/example.yaml'),'\n# changed\n');assert.throws(()=>applyLegacyGroups({plan,settings:x.settings,pairedUsers:x.pairedUsers,root:x.appRoot,save:()=>{}}),/发生变化/);
});
test('rejects identity discrepancies and preserves wildcard semantics',t=>{
 const x=fixture(t);x.policy.people=['member'];fs.writeFileSync(path.join(x.legacyRoot,'policies/groups/example.yaml'),stringify(x.policy));assert.throws(()=>previewLegacyGroups(x),/群成员目录/);
 x.policy.people=['member','bot'];x.policy.roles.member.allowFrom=['*'];fs.writeFileSync(path.join(x.legacyRoot,'policies/groups/example.yaml'),stringify(x.policy));assert.equal(previewLegacyGroups(x).result[0].group.membersMode,'all');
});

test('does not import enabled members into the non-container runtime',t=>{
 const x=fixture(t);x.settings.groupSandbox.mode='restricted';const plan=previewLegacyGroups({...x,skillMap:{'legacy-summary':[]}});assert.throws(()=>applyLegacyGroups({plan,settings:x.settings,pairedUsers:x.pairedUsers,root:x.appRoot,save:()=>{}}),/必须启用隔离容器/);
});
