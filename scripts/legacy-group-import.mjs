import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {pathToFileURL} from 'node:url';import {parse} from 'yaml';
import {root as appRoot,loadConfig,saveConfig,validate} from '../src/config.mjs';import {skillCatalog} from '../src/buddy-skills.mjs';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const safeSlug=s=>typeof s==='string'&&/^[a-z0-9-]{1,80}$/.test(s);
const inside=(root,p)=>p===root||p.startsWith(root+path.sep);
function read(file){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>1024*1024)throw Error('源配置文件无效');return fs.readFileSync(file,'utf8')}
function stopped(root){const f=path.join(root,'.private/service.lock');if(!fs.existsSync(f))return;const p=Number(fs.readFileSync(f,'utf8').trim());if(!Number.isInteger(p)||p<2)throw Error('运行锁无效');try{process.kill(p,0)}catch(e){if(e.code==='ESRCH')return;throw Error('无法确认服务已停止')}throw Error('服务仍在运行')}
export function previewLegacyGroups({legacyRoot,settings,app,groups,pairedUsers=[],skillMap={},includeMemory=true,webSearch={}}){
 const root=fs.realpathSync(legacyRoot);if(!settings.apps?.some(x=>x.id===app)||!Array.isArray(groups)||!groups.length||groups.some(x=>!safeSlug(x))||new Set(groups).size!==groups.length||!Array.isArray(pairedUsers))throw Error('目标应用或群选择无效');
 const identityText=read(path.join(root,'policies/identities.json')),directory=JSON.parse(identityText),sourceHashes={identities:sha(identityText)},result=[];const availableSkills=new Set(skillCatalog.map(s=>s.name));
 for(const slug of groups){
  const binding=directory.groupBindings?.[slug];if(!binding||binding.channel!=='feishu'||typeof binding.groupId!=='string'||!binding.groupId)throw Error('群绑定无效');
  const policyText=read(path.join(root,'policies/groups',slug+'.yaml')),policy=parse(policyText);sourceHashes[slug]=sha(policyText);
  if(policy.group?.id!==binding.groupId||policy.group?.slug!==slug||policy.roles?.owner?.identityRef!==binding.ownerIdentityRef)throw Error('群策略与身份目录不一致');
  const people=policy.people,declared=directory.groupPeople?.[slug];if(!Array.isArray(people)||!Array.isArray(declared)||people.length!==declared.length||people.some(x=>!declared.includes(x)))throw Error('群成员目录与策略不一致');
  const owner=directory.identities?.[binding.ownerIdentityRef]?.feishuOpenId;if(typeof owner!=='string'||!owner||!pairedUsers.includes(owner))throw Error('群所有者尚未与目标应用配对');
  if(settings.groupAccess?.some(x=>x.app===app&&x.chat===binding.groupId))throw Error('目标群已有配置，不能覆盖');
  const member=policy.roles?.member||{};if(typeof member.canTrigger!=='boolean'||(member.allowFrom!==undefined&&(!Array.isArray(member.allowFrom)||member.allowFrom.some(x=>typeof x!=='string'))))throw Error('成员触发策略无效');const members=[],bots=[];for(const ref of people){const p=directory.identities?.[ref];if(!p||typeof p.feishuOpenId!=='string'||!p.feishuOpenId)throw Error('群成员身份不完整');if(member.canTrigger)(p.kind==='bot'?bots:members).push(p.feishuOpenId)}
  const grants=policy.skillGrants?.member||[];if(!Array.isArray(grants)||grants.some(x=>typeof x!=='string'))throw Error('群技能策略无效');const missing=grants.filter(x=>!Object.hasOwn(skillMap,x));const mapped=[];
  for(const grant of grants){const values=skillMap[grant];if(values!==undefined&&(!Array.isArray(values)||values.some(x=>!availableSkills.has(x))))throw Error('技能映射无效');mapped.push(...(values||[]))}
  const contextFiles=[];if(includeMemory){const runtime=fs.realpathSync(binding.workspace),allowed=fs.realpathSync(path.join(root,'runtimes'));if(!inside(allowed,runtime))throw Error('群工作区不属于已登记目录');const file=path.join(runtime,'MEMORY.md');if(fs.existsSync(file)){read(file);contextFiles.push(file)}}
  const base=settings.policies.group,policyOverride={...base,localFiles:false,localFileWrite:false,documentRead:false,documentWrite:false,folderDocumentRead:false,folderDocumentWrite:false,allowAllDocuments:false,allowCreateDocuments:false,imageGeneration:false,allowedDocuments:[],allowedFolders:[]};
  const group={app,chat:binding.groupId,membersMode:member.canTrigger?(member.allowFrom?.includes('*')?'all':'allowlist'):'owner',admins:[owner],members:[...new Set(members)],bots:[...new Set(bots)],skills:[...new Set(mapped)],contextFiles,webSearchEnabled:webSearch[slug]===true,policy:policyOverride};
  result.push({slug,group,missingSkillMappings:missing,warnings:['资源权限默认关闭，需逐群核对文档、文件夹、图片与本地文件授权','历史、提醒与调度不在此导入范围',...(bots.length?['机器人仍需在全局机器人白名单中单独授权']:[])]});
 }
 const configHash=sha(JSON.stringify(settings));const candidate={...settings,groupAccess:[...(settings.groupAccess||[]),...result.map(x=>x.group)]};validate(candidate);
 return {format:'everbuddy-legacy-group-preview-v1',legacyRoot:root,app,groups,skillMap,includeMemory,webSearch,sourceHashes,configHash,result};
}
export function applyLegacyGroups({plan,settings,pairedUsers,root=appRoot,save=saveConfig}){
 if(!plan||plan.format!=='everbuddy-legacy-group-preview-v1')throw Error('迁移预览无效');stopped(root);
 const fresh=previewLegacyGroups({legacyRoot:plan.legacyRoot,settings,app:plan.app,groups:plan.groups,skillMap:plan.skillMap,includeMemory:plan.includeMemory,webSearch:plan.webSearch,pairedUsers});
 if(JSON.stringify(fresh)!==JSON.stringify(plan))throw Error('配置或来源自预览后发生变化，请重新预览');if(fresh.result.some(x=>x.missingSkillMappings.length))throw Error('仍有未映射技能，请先处理');if(fresh.result.some(x=>x.group.membersMode!=='owner'||x.group.bots.length)&&settings.groupSandbox?.mode!=='container')throw Error('导入群成员前必须启用隔离容器');
 const next={...settings,groupAccess:[...(settings.groupAccess||[]),...fresh.result.map(x=>x.group)]};validate(next);stopped(root);save(next);return {groups:fresh.result.length};
}
function users(app){const f=path.join(appRoot,'.private',app,'state.json');if(!fs.existsSync(f))return [];const x=JSON.parse(fs.readFileSync(f,'utf8'));return Array.isArray(x.users)?x.users:[]}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [op,a,b]=process.argv.slice(2);if(op==='preview'&&a&&b){const spec=JSON.parse(fs.readFileSync(a,'utf8'));const plan=previewLegacyGroups({...spec,settings:loadConfig(),pairedUsers:users(spec.app)});fs.writeFileSync(b,JSON.stringify(plan,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({groups:plan.result.length,unmappedSkills:plan.result.reduce((n,x)=>n+x.missingSkillMappings.length,0),preview:b}));}else if(op==='apply'&&a&&!b){const plan=JSON.parse(fs.readFileSync(a,'utf8'));console.log(JSON.stringify(applyLegacyGroups({plan,settings:loadConfig(),pairedUsers:users(plan.app)})));}else throw Error('用法：legacy-group-import.mjs preview <本地配置> <新预览文件> | apply <预览文件>');}
