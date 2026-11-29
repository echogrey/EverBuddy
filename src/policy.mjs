import fs from 'node:fs';import path from 'node:path';import {root} from './config.mjs';import {documentId} from './feishu.mjs';
export function policyFor(config,type,{appId,chatId}={}){if(type!=='group')return config.policies.private;return config.groupAccess?.find(g=>g.app===appId&&g.chat===chatId)?.policy||config.policies.group;}
export function checkDocument(policy,value,write=false){const id=documentId(value);if(write&&!policy.documentWrite)throw Error('当前会话禁止写飞书文档');if(!write&&!policy.documentRead)throw Error('当前会话禁止读飞书文档');if(!policy.allowAllDocuments&&!policy.allowedDocuments.includes(id))throw Error('文档不在当前会话白名单');return id;}
export function checkFolder(policy,value){if(!policy.documentWrite)throw Error('禁止新建文档');if(!value||!policy.allowedFolders.includes(value))throw Error('文件夹不在白名单');}
export function localPath(policy,name,base=path.join(root,'workspace')){
 if(!policy.localFiles)throw Error('当前会话禁止访问本地文件');
 if(typeof name!=='string'||!name||name.includes('\0')||path.isAbsolute(name))throw Error('文件路径无效');
 if(fs.lstatSync(base).isSymbolicLink())throw Error('工作目录不能是软链接');
 const realBase=fs.realpathSync(base),target=path.resolve(realBase,name);
 if(target!==realBase&&!target.startsWith(realBase+path.sep))throw Error('文件路径超出允许目录');
 let current=realBase;const parts=path.relative(realBase,target).split(path.sep).filter(Boolean);
 for(let i=0;i<parts.length;i++){
  current=path.join(current,parts[i]);let stat;
  try{stat=fs.lstatSync(current)}catch(e){if(e.code==='ENOENT'&&i===parts.length-1)return path.resolve(base,name);throw e}
  if(stat.isSymbolicLink())throw Error('不能访问软链接');
  if(i<parts.length-1&&!stat.isDirectory())throw Error('父路径不是目录');
  if(stat.isFile()&&stat.nlink!==1)throw Error('不能访问硬链接文件');
 }
 return path.resolve(base,name);
}
export function readLocalText(policy,name,base=path.join(root,'workspace')){
 const file=localPath(policy,name,base);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>200000)throw Error('文件不可读取或超过 200 KB');return fs.readFileSync(fd,'utf8')}finally{fs.closeSync(fd)}
}

export function canWriteLocal(policy,type){return policy.localFiles===true&&(policy.localFileWrite??(type!=='group'))===true;}
export function writeLocalText(policy,type,name,text,base=path.join(root,'workspace')){
 if(!canWriteLocal(policy,type))throw Error('当前会话禁止写入本地文件');
 const file=localPath(policy,name,base);const flags=fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK;
 const fd=fs.openSync(file,flags,0o600);try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1)throw Error('文件不可写入或包含硬链接');fs.ftruncateSync(fd,0);fs.writeFileSync(fd,text,'utf8')}finally{fs.closeSync(fd)}return {path:file};
}
