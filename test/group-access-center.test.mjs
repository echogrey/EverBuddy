import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {once} from 'node:events';import {chromium} from 'playwright';
import {startCenter} from '../src/center.mjs';import {validate} from '../src/config.mjs';

test('configuration center saves separate group roles and resource permissions',async t=>{
 let config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url),'utf8'));
 const app={name:'Test Buddy',ws:{getConnectionStatus:()=>({state:'connected'})},store:{data:{users:['owner'],groups:['group'],chats:{group:{type:'group'}},topics:{},history:{},observedBots:{},mentionDirectory:{}}}};
 const server=startCenter({apps:new Map([['main',app]]),scheduler:{state:{}},voiceOutput:{status:()=>({})},loadConfig:()=>structuredClone(config),saveConfig:c=>{validate(c);config=structuredClone(c)},port:0});
 await once(server,'listening');t.after(()=>server.close());const browser=await chromium.launch({headless:true});t.after(()=>browser.close());const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>document.querySelector('#groupAccessTarget')?.options.length>0);
 await page.locator('[data-tab="permissions"]').click();await page.selectOption('#groupMembersMode','allowlist');await page.fill('#groupAdmins','admin');await page.fill('#groupMembers','member');await page.fill('#groupBots','bot');
 await page.fill('#groupContextFiles','/tmp/group-memory.md');await page.check('#groupWebSearch');await page.fill('#groupBackground','group facts');await page.fill('#groupPreferences','prefer concise replies');await page.uncheck('#groupSkill-weather');await page.check('#groupPolicyOverride');await page.check('#groupResource-documentRead');await page.check('#groupResource-folderDocumentRead');await page.fill('#groupAllowedDocuments','doc-a');
 await page.getByRole('button',{name:'保存此群设置'}).click();await page.waitForTimeout(100);
 await page.fill('#privateContextFiles','/tmp/profile.md\n/tmp/memory.md');await page.fill('#groupSandboxImage','everbuddy-member:test');await page.fill('#groupSandboxHost','unix:///tmp/docker.sock');await page.getByRole('button',{name:'保存权限',exact:true}).click();await page.waitForTimeout(100);
 assert.deepEqual(config.privateRuntime.contextFiles,['/tmp/profile.md','/tmp/memory.md']);
 assert.deepEqual(config.groupSandbox,{mode:'container',image:'everbuddy-member:test',dockerHost:'unix:///tmp/docker.sock'});
 assert.deepEqual(errors,[]);assert.equal(config.groupAccessDefault,'owner');assert.equal(config.groupAccess.length,1);
 const rule=config.groupAccess[0];assert.equal(rule.webSearchEnabled,true);assert.deepEqual(rule.contextFiles,['/tmp/group-memory.md']);assert.equal(rule.app,'main');assert.equal(rule.chat,'group');assert.equal(rule.membersMode,'allowlist');assert.deepEqual(rule.admins,['admin']);assert.deepEqual(rule.members,['member']);assert.deepEqual(rule.bots,['bot']);assert.equal(rule.background,'group facts');assert.equal(rule.preferences,'prefer concise replies');assert.equal(rule.skills.includes('weather'),false);assert.equal(rule.skills.includes('workspace-files'),true);assert.equal(rule.policy.documentRead,true);assert.equal(rule.policy.folderDocumentRead,true);assert.deepEqual(rule.policy.allowedDocuments,['doc-a']);
});
