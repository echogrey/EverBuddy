import fs from 'node:fs';import path from 'node:path';
// The caller's owner flag must come from the verified pairing, never the message.
export function groupOwnerDirectory(config,{appId,chatId,chatType,sender,summaryMode,scheduledTask}){
 if(chatType!=='group'||sender?.type!=='user'||sender.owner!==true||summaryMode||scheduledTask)return null;
 const groups=config.groupAccess||[],entry=groups.find(g=>g.app===appId&&g.chat===chatId);if(!entry?.ownerRuntimeDirectory)return null;
 const directory=entry.ownerRuntimeDirectory;if(!directory||!path.isAbsolute(directory)||path.normalize(directory)!==directory||directory===path.parse(directory).root)throw Error('本群本人运行目录未配置');
 if(fs.realpathSync(directory)!==directory||!fs.statSync(directory).isDirectory())throw Error('本群本人运行目录不存在或包含软链接');
 for(const other of groups){if(other===entry)continue;for(const candidate of [other.ownerRuntimeDirectory,other.workspaceDirectory,other.adminHost?.directory])if(candidate){const actual=fs.realpathSync(candidate);if(actual===directory||actual.startsWith(directory+path.sep)||directory.startsWith(actual+path.sep))throw Error('本群本人运行目录不能与其他群重叠');}}
 return directory;
}

export function groupOwnerRuntime(config,context){const entry=config.groupAccess?.find(g=>g.app===context.appId&&g.chat===context.chatId);if(entry?.ownerRuntimeEnabled!==true)return null;return groupOwnerDirectory(config,context);}
