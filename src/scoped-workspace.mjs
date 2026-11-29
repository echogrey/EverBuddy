import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Group workspaces never share the owner's workspace or another app's group.
export function workspaceForContext(root,{appId,chatId,chatType}){
 if(chatType!=='group')return path.join(root,'workspace');
 if(!appId||!chatId)throw Error('群工作区缺少应用或群身份');
 const id=crypto.createHash('sha256').update(JSON.stringify([appId,chatId])).digest('hex');
 const parent=path.join(root,'.private','group-workspaces');
 fs.mkdirSync(parent,{recursive:true,mode:0o700});
 if(fs.lstatSync(parent).isSymbolicLink())throw Error('群工作区根目录不能是软链接');
 const base=path.join(parent,id);
 if(fs.existsSync(base)&&fs.lstatSync(base).isSymbolicLink())throw Error('群工作区不能是软链接');
 fs.mkdirSync(base,{recursive:true,mode:0o700});
 return base;
}
