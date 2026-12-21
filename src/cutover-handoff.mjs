import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {openCutoverBuffer} from './cutover-buffer.mjs';

const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const syncDir=dir=>{const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}};
function read(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>4096||(s.mode&0o077)!==0)throw Error('交接记录无效');return JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}
}
function writeExclusive(file,value){
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 syncDir(path.dirname(file));
}

// This journal only records invocation. It cannot prove processing or delivery,
// and it does not establish sole consumer ownership or close network gaps.
export function openCutoverHandoff({bufferDir,journalDir,app,authorize}){
 if(typeof app!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(app)||typeof authorize!=='function')throw Error('交接范围无效');
 const buffer=openCutoverBuffer(bufferDir),st=fs.lstatSync(journalDir);
 if(!st.isDirectory()||st.isSymbolicLink()||(st.mode&0o077)!==0)throw Error('交接目录不安全');
 const dir=fs.realpathSync(journalDir),bufferReal=fs.realpathSync(bufferDir);
 if(dir===bufferReal||dir.startsWith(bufferReal+path.sep)||bufferReal.startsWith(dir+path.sep))throw Error('交接目录须独立于消息缓冲');
 const key=e=>hash(e.app+'\0'+e.event.message.message_id);
 function readPhase(name){let record;try{record=read(path.join(dir,name+'.json'))}catch(e){if(e.code==='ENOENT')return false;throw e}if(record?.format!=='everbuddy-handoff-'+name+'-v1'||record.app!==app)throw Error('接收门阶段记录无效');return true}
 function markPhase(name){if(authorize()!==true)throw Error('交接未获授权');if(!readPhase(name))writeExclusive(path.join(dir,name+'.json'),{format:'everbuddy-handoff-'+name+'-v1',app});}
 const entries=()=>{const list=buffer.list();if(list.some(e=>e.app!==app))throw Error('缓冲包含其他应用');const allowed=new Set(['opened.json','rollback.json',...list.flatMap(e=>[key(e)+'.attempt.json',key(e)+'.returned.json',key(e)+'.resolved.json'])]);if(fs.readdirSync(dir).some(name=>!allowed.has(name)))throw Error('交接目录含未知记录');readPhase('opened');readPhase('rollback');return list};
 function state(entry,withResolution=false){
  const k=key(entry),started=path.join(dir,k+'.attempt.json'),returned=path.join(dir,k+'.returned.json');
  const resolved=path.join(dir,k+'.resolved.json');let a,b,c;try{a=read(started)}catch(e){if(e.code!=='ENOENT')throw e}try{b=read(returned)}catch(e){if(e.code!=='ENOENT')throw e}try{c=read(resolved)}catch(e){if(e.code!=='ENOENT')throw e}
  const valid=x=>x?.format==='everbuddy-handoff-v1'&&x.app===app&&x.messageId===entry.event.message.message_id&&x.digest===entry.digest;
  if((a&&!valid(a))||(b&&!valid(b))||(c&&(!valid(c)||!['handled','not_required'].includes(c.outcome)||typeof c.evidence!=='string'||!/^[A-Za-z0-9:_.-]{1,200}$/.test(c.evidence)))||((b||c)&&!a))throw Error('交接记录与消息不一致');
  const status=c?'resolved':b?'invoked':a?'uncertain':'not_attempted';
  return withResolution?{state:status,...(c?{resolution:{outcome:c.outcome,evidence:c.evidence}}:{})}:status;
 }
 return {
  wasOpened:()=>readPhase('opened'),
  isRollingBack:()=>readPhase('rollback'),
  markOpened:()=>markPhase('opened'),
  markRollback:()=>markPhase('rollback'),
  list(){return entries().map(e=>({messageId:e.event.message.message_id,chatId:e.event.message.chat_id,state:state(e)}));},
  inspect(){return entries().map(e=>({messageId:e.event.message.message_id,chatId:e.event.message.chat_id,...state(e,true)}));},
  attempt(messageId,accept,{evidence}={}){
   if(typeof accept!=='function'||authorize()!==true)throw Error('交接未获授权或单消费者状态不可核验');
   if(evidence!==undefined&&(typeof evidence!=='string'||!/^[A-Za-z0-9:_.-]{1,200}$/.test(evidence)))throw Error('交接证据无效');
   const matches=entries().filter(e=>e.event.message.message_id===messageId);if(matches.length!==1)throw Error('缓冲消息不唯一');const entry=matches[0];
   if(state(entry)!=='not_attempted')throw Error('消息已尝试交接，必须核查，不能自动重试');
   const record={format:'everbuddy-handoff-v1',app,messageId,digest:entry.digest,...(evidence===undefined?{}:{evidence})},k=key(entry);
   writeExclusive(path.join(dir,k+'.attempt.json'),record);
   if(authorize()!==true)throw Error('交接授权已变化，须核查');
   const result=accept(entry.event);if(result&&typeof result.then==='function')throw Error('接收入口必须同步，须核查');
   writeExclusive(path.join(dir,k+'.returned.json'),record);
   return {invoked:true,completed:false};
  },
  resolve(messageId,{outcome,evidence}={}){
   if(authorize()!==true||!['handled','not_required'].includes(outcome)||typeof evidence!=='string'||!/^[A-Za-z0-9:_.-]{1,200}$/.test(evidence))throw Error('处理证据或授权无效');
   const matches=entries().filter(e=>e.event.message.message_id===messageId);if(matches.length!==1)throw Error('缓冲消息不唯一');const entry=matches[0],current=state(entry);
   if(!['uncertain','invoked'].includes(current))throw Error('消息没有待核查的交接尝试');
   if(authorize()!==true)throw Error('交接授权已变化');const record={format:'everbuddy-handoff-v1',app,messageId,digest:entry.digest,outcome,evidence};writeExclusive(path.join(dir,key(entry)+'.resolved.json'),record);return {resolved:true};
  },
 };
}

// A process started in handoff mode always starts paused, including after a
// restart. The caller must retain that mode until transition is verified.
export function createHandoffTargetGate({bufferDir,journalDir,app,authorize,continueServing=authorize,accept,handleCard}){
 if(typeof accept!=='function'||typeof handleCard!=='function'||typeof continueServing!=='function')throw Error('接收入口无效');
 const buffer=openCutoverBuffer(bufferDir),handoff=openCutoverHandoff({bufferDir,journalDir,app,authorize});let paused=true,rollingBack=handoff.isRollingBack();
 function ordered(){
  const events=buffer.list(),states=new Map(handoff.list().map(x=>[x.messageId,x.state])),groups=new Map();
  for(const entry of events){const m=entry.event.message,group=groups.get(m.chat_id)||[];group.push({id:m.message_id,time:Number(m.create_time),state:states.get(m.message_id)});groups.set(m.chat_id,group)}
  for(const group of groups.values())if(group.length>1){
   if(group.some(x=>!Number.isSafeInteger(x.time)||x.time<=0)||new Set(group.map(x=>x.time)).size!==group.length)throw Error('同一会话消息顺序不明确，须人工核查');
   group.sort((a,b)=>a.time-b.time);let pending=false;for(const item of group){if(!['invoked','resolved'].includes(item.state))pending=true;else if(pending)throw Error('同一会话出现较早未交接消息，须人工核查')}
  }
  return groups;
 }
 return {
  get paused(){return paused},
  get wasOpened(){return handoff.wasOpened()},
  get rollingBack(){return rollingBack},
  beginRollback(){if(authorize()!==true)throw Error('回退未获授权');paused=true;rollingBack=true;handoff.markRollback();return {paused:true,rollingBack:true}},
  message(event){if(paused){buffer.capture(app,event);return}if(continueServing()!==true)throw Error('共享锁不可核验，暂不接收消息');return accept(event)},
  card(event){return paused||continueServing()!==true?{toast:{type:'info',content:'服务正在切换，请稍后重新操作。'}}:handleCard(event)},
  list(){return handoff.list()},
  attempt(messageId){if(rollingBack)throw Error('已进入回退，不能尝试向新版交接');if(!paused)throw Error('接收门已打开');const groups=ordered(),group=[...groups.values()].find(items=>items.some(x=>x.id===messageId));if(!group||group.find(x=>!['invoked','resolved'].includes(x.state))?.id!==messageId)throw Error('请先核查并按会话顺序交接');return handoff.attempt(messageId,accept)},
  resolve(messageId,proof){if(!paused)throw Error('接收门已打开');ordered();return handoff.resolve(messageId,proof)},
  resume(){
   if(rollingBack)throw Error('已进入回退，不能重新打开接收门');
   if(!paused||authorize()!==true)throw Error('交接状态或授权不可核验');
   ordered();const pending=handoff.list().filter(e=>e.state!=='resolved');if(pending.length)throw Error('还有未交接或待核查消息，不能打开接收门');
   if(authorize()!==true)throw Error('交接授权已变化');handoff.markOpened();if(authorize()!==true)throw Error('交接授权已变化');paused=false;return {paused:false};
  },
 };
}
