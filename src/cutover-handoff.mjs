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
 const entries=()=>{const list=buffer.list();if(list.some(e=>e.app!==app))throw Error('缓冲包含其他应用');const allowed=new Set(list.flatMap(e=>[key(e)+'.attempt.json',key(e)+'.returned.json']));if(fs.readdirSync(dir).some(name=>!allowed.has(name)))throw Error('交接目录含未知记录');return list};
 function state(entry){
  const k=key(entry),started=path.join(dir,k+'.attempt.json'),returned=path.join(dir,k+'.returned.json');
  let a,b;try{a=read(started)}catch(e){if(e.code!=='ENOENT')throw e}try{b=read(returned)}catch(e){if(e.code!=='ENOENT')throw e}
  const valid=x=>x?.format==='everbuddy-handoff-v1'&&x.app===app&&x.messageId===entry.event.message.message_id&&x.digest===entry.digest;
  if((a&&!valid(a))||(b&&!valid(b))||(b&&!a))throw Error('交接记录与消息不一致');
  return b?'invoked':a?'uncertain':'not_attempted';
 }
 return {
  list(){return entries().map(e=>({messageId:e.event.message.message_id,chatId:e.event.message.chat_id,state:state(e)}));},
  attempt(messageId,accept){
   if(typeof accept!=='function'||authorize()!==true)throw Error('交接未获授权或单消费者状态不可核验');
   const matches=entries().filter(e=>e.event.message.message_id===messageId);if(matches.length!==1)throw Error('缓冲消息不唯一');const entry=matches[0];
   if(state(entry)!=='not_attempted')throw Error('消息已尝试交接，必须核查，不能自动重试');
   const record={format:'everbuddy-handoff-v1',app,messageId,digest:entry.digest},k=key(entry);
   writeExclusive(path.join(dir,k+'.attempt.json'),record);
   if(authorize()!==true)throw Error('交接授权已变化，须核查');
   const result=accept(entry.event);if(result&&typeof result.then==='function')throw Error('接收入口必须同步，须核查');
   writeExclusive(path.join(dir,k+'.returned.json'),record);
   return {invoked:true,completed:false};
  },
 };
}
