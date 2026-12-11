import fs from 'node:fs';
import path from 'node:path';

// This explicitly delegates host execution; it is not a sandbox. The reviewer
// is a separately paired owner, never an identity inferred from the requester.
export function groupAdminRuntime(config,{appId,chatId,chatType,sender,summaryMode=false,scheduledTask=false}={}){
 if(chatType!=='group'||summaryMode||scheduledTask||sender?.type!=='user'||sender.owner===true||!sender.id)return null;
 const groups=config.groupAccess||[],group=groups.find(g=>g.app===appId&&g.chat===chatId),grant=group?.adminHost;
 if(grant?.enabled!==true||!group.admins.includes(sender.id)||!grant.admins.includes(sender.id))return null;
 const directory=grant.directory;
 if(!directory||!path.isAbsolute(directory)||path.normalize(directory)!==directory||directory===path.parse(directory).root||fs.realpathSync(directory)!==directory||!fs.statSync(directory).isDirectory())throw Error('管理员本机工作目录无效');
 for(const other of groups){if(other===group)continue;for(const candidate of [other.workspaceDirectory,other.ownerRuntimeDirectory,other.adminHost?.directory])if(candidate){const actual=fs.realpathSync(candidate);if(actual===directory||actual.startsWith(directory+path.sep)||directory.startsWith(actual+path.sep))throw Error('管理员本机目录不能与其他群重叠');}}
 return {directory,reviewer:grant.reviewer,requester:sender.id};
}
