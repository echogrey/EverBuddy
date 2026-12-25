import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {once} from 'node:events';import {chromium} from 'playwright';
import os from 'node:os';import path from 'node:path';
import {startCenter} from '../src/center.mjs';import {validate} from '../src/config.mjs';

test('configuration center saves separate group roles and resource permissions',async t=>{
 const workspace=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'group-center-')));t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
 let config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));
 const app={name:'Test Buddy',ws:{getConnectionStatus:()=>({state:'connected'})},store:{data:{users:['owner'],groups:['group'],chats:{group:{type:'group'}},topics:{},history:{},observedBots:{},mentionDirectory:{}}}};
 const server=startCenter({apps:new Map([['main',app]]),scheduler:{state:{}},voiceOutput:{status:()=>({})},loadConfig:()=>structuredClone(config),saveConfig:c=>{validate(c);config=structuredClone(c)},port:0});
 await once(server,'listening');t.after(()=>server.close());const browser=await chromium.launch({headless:true});t.after(()=>browser.close());const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>document.querySelector('#groupAccessTarget')?.options.length>0);
 await page.locator('[data-tab="permissions"]').click();await page.selectOption('#groupMembersMode','allowlist');await page.selectOption('#groupEffort','medium');await page.check('#groupMemberRecurringReminders');await page.selectOption('#groupReminderVisibility','group');await page.selectOption('#groupDocumentWriteAccess','admin');await page.selectOption('#groupOneTimeReminderMentionPolicy','explicit');await page.fill('#groupAdmins','admin');await page.fill('#groupMembers','member');await page.fill('#groupBots','bot');
 await page.fill('#groupAliases','伙伴群\nFriends');await page.fill('#groupWorkspaceDirectory',workspace);await page.fill('#groupContextFiles','/tmp/group-memory.md');await page.fill('#groupOwnerReviewFiles','profile | /tmp/profile.md');await page.check('#groupWebSearch');await page.fill('#groupBackground','group facts');await page.fill('#groupPreferences','prefer concise replies');await page.uncheck('#groupSkill-weather');await page.check('#groupPolicyOverride');await page.check('#groupResource-documentRead');await page.check('#groupResource-folderDocumentRead');await page.fill('#groupAllowedDocuments','doc-a');await page.fill('#groupAllowedFolders','folder-token');await page.fill('#groupDefaultFolder','https://example.feishu.cn/drive/folder/folder-token?from=share');
 await page.getByRole('button',{name:'保存此群设置'}).click();await page.waitForTimeout(100);
 await page.fill('#privateContextFiles','/tmp/profile.md\n/tmp/memory.md');await page.fill('#privateContextDateTimezone','Asia/Singapore');await page.fill('#groupSandboxImage','everbuddy-member:test');await page.fill('#groupSandboxHost','unix:///tmp/docker.sock');await page.fill('#groupSandboxColimaProfile','group-test');await page.check('#groupSandboxProxyBridge');await page.uncheck('#botSemanticDecision');await page.getByRole('button',{name:'保存权限',exact:true}).click();await page.waitForTimeout(100);
 assert.deepEqual(config.privateRuntime.contextFiles,['/tmp/profile.md','/tmp/memory.md']);assert.equal(config.privateRuntime.contextDateTimezone,'Asia/Singapore');assert.equal(config.botMessages.semanticDecisionEnabled,false);
 assert.equal(config.groupAccess[0].reasoningEffort,'medium');assert.deepEqual(config.groupAccess[0].groupAliases,['伙伴群','Friends']);
 assert.deepEqual(config.groupSandbox,{mode:'container',image:'everbuddy-member:test',dockerHost:'unix:///tmp/docker.sock',colimaProfile:'group-test',proxyBridge:true});
 assert.deepEqual(errors,[]);assert.equal(config.groupAccessDefault,'owner');assert.equal(config.groupAccess.length,1);
 const rule=config.groupAccess[0];assert.equal(rule.workspaceDirectory,workspace);assert.equal(rule.webSearchEnabled,true);assert.equal(rule.memberRecurringReminders,true);assert.equal(rule.reminderVisibility,'group');assert.equal(rule.documentWriteAccess,'admin');assert.equal(rule.oneTimeReminderMentionPolicy,'explicit');assert.deepEqual(rule.contextFiles,['/tmp/group-memory.md']);assert.deepEqual(rule.ownerReviewFiles,[{name:'profile',path:'/tmp/profile.md'}]);assert.equal(rule.app,'main');assert.equal(rule.chat,'group');assert.equal(rule.membersMode,'allowlist');assert.deepEqual(rule.admins,['admin']);assert.deepEqual(rule.members,['member']);assert.deepEqual(rule.bots,['bot']);assert.equal(rule.background,'group facts');assert.equal(rule.preferences,'prefer concise replies');assert.equal(rule.skills.includes('weather'),false);assert.equal(rule.skills.includes('workspace-files'),true);assert.equal(rule.policy.documentRead,true);assert.equal(rule.policy.folderDocumentRead,true);assert.equal(rule.defaultFolder,'folder-token');assert.deepEqual(rule.policy.allowedDocuments,['doc-a']);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#groupAccessTarget')?.options.length>0);await page.locator('[data-tab="permissions"]').click();
 assert.equal(await page.inputValue('#groupEffort'),'medium');assert.equal(await page.inputValue('#groupAliases'),'伙伴群\nFriends');assert.equal(await page.isChecked('#botSemanticDecision'),false);await page.fill('#groupAliases','');await page.getByRole('button',{name:'保存此群设置'}).click();await page.waitForTimeout(100);assert.equal(config.groupAccess[0].groupAliases,undefined);
 await page.getByRole('button',{name:'添加功能',exact:true}).click();
 const row=page.locator('#groupRelays fieldset');
 const thread=crypto.randomUUID();
 await row.locator('[name=name]').fill('勘误');
 await row.locator('[name=threadId]').fill(thread);
 await row.locator('[name=senders]').fill('member');
 await row.locator('[name=directory]').fill(workspace);
 await row.locator('[type=checkbox]').first().check();
 async function save(){
  const refreshed=page.waitForResponse(r=>r.url().endsWith('/api/state'));
  const sent=page.waitForResponse(r=>r.url().endsWith('/api/config'));
  await page.getByRole('button',{name:'保存此群设置'}).click();
  assert.equal((await sent).ok(),true);await refreshed;
  await page.reload();await page.waitForFunction(()=>document.querySelector('#groupAccessTarget')?.options.length>0);
  await page.locator('[data-tab="permissions"]').click();
 }
 await save();assert.equal(config.groupAccess[0].sessionRelays[0].threadId,thread);
 assert.equal(await row.locator('[name=name]').inputValue(),'勘误');
 await row.locator('[type=checkbox]').first().uncheck();await save();
 assert.equal(config.groupAccess[0].sessionRelays[0].enabled,false);
 await row.getByRole('button',{name:'删除绑定'}).click();await save();
 assert.equal(config.groupAccess[0].sessionRelays,undefined);
 assert.deepEqual(errors,[]);
});
