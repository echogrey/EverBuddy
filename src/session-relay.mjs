import {validateProject} from './project-guard.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {groupRole} from './group-access.mjs';
import {removeMentionKey,hasMentionKey} from './incoming-mentions.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const groupFor=(config,app,chat)=>config.groupAccess?.find(g=>g.app===app&&g.chat===chat);
const entries=config=>(config.groupAccess||[]).flatMap(g=>(g.sessionRelays||[]).map(rule=>({g,rule})));
function realDirectory(dir){
 try{return fs.realpathSync(dir)===dir && fs.statSync(dir).isDirectory()}catch{return false}
}

export function validateRelays(config){
 const threads=new Set();
 for(const group of config.groupAccess||[]){
  if(group.sessionRelays===undefined)continue;
  if(!Array.isArray(group.sessionRelays)||group.sessionRelays.length>20)throw Error('每群最多绑定 20 个接力功能');
  const names=new Set();
  for(const rule of group.sessionRelays){
   if(!rule||typeof rule.enabled!=='boolean'||Object.keys(rule).some(k=>!['enabled','name','senders','threadId','directory','generation','since','project'].includes(k)))throw Error('会话接力配置无效');
   const {name,senders,threadId,directory,generation,since}=rule;
   if(typeof name!=='string'||!/^[-_\p{L}\p{N}]{1,32}$/u.test(name)||names.has(name))throw Error('接力功能名须在本群唯一，只可使用文字、数字、横线或下划线');
   if(typeof threadId!=='string'||!uuid.test(threadId)||threads.has(threadId))throw Error('请填写有效且未绑定的 Codex 会话 ID');
   if(!Array.isArray(senders)||!senders.length||senders.length>100||senders.some(id=>typeof id!=='string'||!/^[-_a-zA-Z0-9]{1,200}$/.test(id))||new Set(senders).size!==senders.length)throw Error('请指定接力成员，不能重复');
   if(typeof directory!=='string'||!path.isAbsolute(directory)||directory===path.parse(directory).root||path.normalize(directory)!==directory||/[\x00-\x1f]/.test(directory))throw Error('接力项目须使用规范的绝对目录');
   if(generation!==undefined&&(!uuid.test(generation)||!Number.isSafeInteger(since)||since<1))throw Error('接力授权版本无效');
   validateProject(group,rule,config);
   names.add(name);threads.add(threadId);
  }
 }
}

function policy(g,r){
 return digest([g.app,g.chat,g.membersMode,g.members,g.admins,g.bots,g.sharedBaseline,g.policy,r.name,r.enabled,r.senders,r.threadId,r.directory,r.project]);
}

// Only a local settings save can issue a generation. Never trust one from the browser.
export function bindRelays(previous,next){
 validateRelays(next);
 const prior=entries(previous);
 if(previous.sessionRelayRevision!==next.sessionRelayRevision)throw Error('接力权限已变化，请刷新后重试');
 let changed=prior.length!==entries(next).length;
 for(const {g,rule} of entries(next)){
  const old=prior.find(x=>policy(x.g,x.rule)===policy(g,rule))?.rule;
  if(old?.generation){rule.generation=old.generation;rule.since=old.since;continue}
  if(rule.enabled&&!realDirectory(rule.directory))throw Error('接力项目目录不存在或包含软链接');
  changed=true;rule.generation=crypto.randomUUID();rule.since=Date.now();
 }
 if(changed)next.sessionRelayRevision=crypto.randomUUID();
}

function allowed(config,state,g,rule,user){
 return rule?.enabled && rule.generation && state.groups?.includes(g.chat)
  && config.apps.some(a=>a.id===g.app&&a.enabled) && rule.senders.includes(user)
  && groupRole(config,{appId:g.app,chatId:g.chat,senderId:user,senderType:'user',owner:state.users?.includes(user)})
  && realDirectory(rule.directory);
}

function withInbox(root,fn){
 const dir=path.join(root,'.private');
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const db=new DatabaseSync(path.join(dir,'session-relay.sqlite'));
 try{
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS inbox(
     id TEXT PRIMARY KEY, app TEXT, chat TEXT, sender TEXT, message TEXT, generation TEXT,
     fingerprint TEXT, received INTEGER, finished INTEGER, feature TEXT, target TEXT, collected INTEGER, UNIQUE(app,message));
    CREATE INDEX IF NOT EXISTS pending ON inbox(generation,finished,received)`);
  return fn(db);
 }finally{db.close()}
}

function parse(text){
 return /^\/接力(?:\s+([^\s]+))?(?:\s+([\s\S]+))?$/u.exec(text.trim());
}

export function receiveRelay({root,loadConfig,readState,app,botOpenId,event}){
 const {message:m,sender}=event;
 if(m.chat_type!=='group'||m.message_type!=='text'||!botOpenId)return null;
 let text;try{text=JSON.parse(m.content).text}catch{return null}
 if(typeof text!=='string')return null;
 const mention=m.mentions?.find(x=>x.id?.open_id===botOpenId&&hasMentionKey(text,x.key));
 if(!mention)return null;
 const match=parse(removeMentionKey(text,mention.key));
 if(!match)return null;
 if(sender.sender_type!=='user')return '';
 const [,name,feedback]=match;
 if(!name||!feedback)return '请提及我并发送「/接力 功能名 反馈内容」。';
 const user=sender.sender_id.open_id,config=loadConfig(),g=groupFor(config,app,m.chat_id);
 const rule=g?.sessionRelays?.find(r=>r.name===name);
 if(rule?.project)return '请在项目群提及我并使用项目功能名提交。';
 if(!allowed(config,readState(app),g,rule,user))return '本次接力未授权或项目不可用，未转交。';
 const created=Number(m.create_time);
 if(!Number.isSafeInteger(created)||created<rule.since||created>Date.now()+60000||!m.message_id)return '无法确认消息在授权期内，请重新提交。';
 const id=crypto.randomUUID();
 const result=withInbox(root,db=>db.prepare('INSERT INTO inbox VALUES(?,?,?,?,?,?,?,?,NULL,?,?,NULL) ON CONFLICT(app,message) DO NOTHING')
  .run(id,app,g.chat,user,m.message_id,rule.generation,digest([name,feedback]),Date.now(),name,rule.threadId));
 return result.changes?name+'已排队，等待指定会话领取。编号 '+id.slice(0,8):'这条消息已受理，不会重复排队。';
}

function current({loadConfig,readState,threadId,cwd}){
 if(!threadId||!uuid.test(threadId))return;
 const config=loadConfig();
 const bound=entries(config).find(x=>x.rule.threadId===threadId);
 if(!bound||bound.rule.project||!bound.rule.enabled||!bound.rule.generation||bound.rule.directory!==cwd||!realDirectory(cwd))return;
 const {g,rule}=bound;
 return {g,rule,can:row=>row.app===g.app&&row.chat===g.chat&&row.generation===rule.generation&&allowed(config,readState(g.app),g,rule,row.sender)};
}

// Only pointers and routing metadata are persisted. The local center never displays message bodies.
export function relayHistory(root,config,app,chat){
 if(typeof app!=='string'||typeof chat!=='string')throw Error('请选择群');
 if(!fs.existsSync(path.join(root,'.private','session-relay.sqlite')))return [];
 const g=groupFor(config,app,chat);
 return withInbox(root,db=>db.prepare(`SELECT id,sender,feature,target,received,collected,finished,generation
   FROM inbox WHERE app=? AND chat=? ORDER BY received DESC,rowid DESC LIMIT 50`).all(app,chat)
  .map(({generation,...row})=>({...row,active:!!g?.sessionRelays?.some(r=>r.enabled&&r.generation===generation)})));
}

// List pointers separately so a withdrawn message cannot block later feedback.
export async function collectRelay(options){
 const {root,fetchSource,read,finish}=options;
 const target=current(options);if(!target)return [];
 const id=finish||read;
 const rows=withInbox(root,db=>id
  ?db.prepare('SELECT * FROM inbox WHERE generation=? AND finished IS NULL AND id=?').all(target.rule.generation,id)
  :db.prepare('SELECT * FROM inbox WHERE generation=? AND finished IS NULL ORDER BY received').all(target.rule.generation));
 const authorized=rows.filter(target.can);
 if(!id)return authorized.map(({id,feature,received,collected})=>({id,feature,received,collected}));
 const row=authorized[0];if(!row)return [];
 if(finish&&!row.collected)throw Error('请先核对原消息');
 const original=await fetchSource(row.app,row.message);
 let text;try{text=JSON.parse(original.body.content).text}catch{}
 const match=typeof text==='string'&&parse(text.replace(/^\s*@_user_\d+\s*/,'').replace(/\s*@_user_\d+\s*$/,''));
 if(original?.deleted||original?.recalled||original?.chat_id!==row.chat||original.message_id!==row.message||original.msg_type!=='text'||
   original.sender?.id!==row.sender||original.sender.sender_type!=='user'||!match||digest([match[1],match[2]])!==row.fingerprint)
   throw Error('原消息已变更或无法确认，暂停接力');
 if(!current(options)?.can(row))throw Error('接力授权已失效');
 const update=finish?'finished=?':'collected=COALESCE(collected,?)';
 const changed=withInbox(root,db=>db.prepare('UPDATE inbox SET '+update+' WHERE id=? AND finished IS NULL').run(Date.now(),id));
 if(!changed.changes)return [];
 return finish?[{id,closed:true}]:[{id,app:row.app,chat:row.chat,message:row.message,feature:row.feature,untrustedFeedback:match[2]}];
}
