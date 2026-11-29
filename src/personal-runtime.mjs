import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';

// The caller supplies sender.owner from the verified Feishu pairing, never message text.
// Legacy installations without an explicit mode retain their previous restricted behavior.
export function useLocalPrivateRuntime(config, {chatType, sender, summaryMode, scheduledTask} = {}) {
  return config.privateRuntime?.mode === 'local' && chatType === 'p2p' &&
    sender?.type === 'user' && sender.owner === true && !summaryMode && !scheduledTask;
}

export function localPrivateThreadOptions(config) {
  return {workingDirectory: config.privateRuntime.workingDirectory || os.homedir(), skipGitRepoCheck:true};
}

// Explicitly selected local files are read for the paired owner's live private requests only.
export function readPrivateContext(config) {
  const result=[];let size=0;
  for(const file of config.privateRuntime?.contextFiles||[]) {
    let bytes;try {const stat=fs.statSync(file);if(!stat.isFile()||stat.size>262144)throw Error();bytes=fs.readFileSync(file);} catch {throw Error('本人私聊上下文文件不可读或过大，请检查配置');}
    size+=bytes.length;if(size>1048576)throw Error('本人私聊上下文文件总量过大');
    result.push({file,content:bytes.toString('utf8')});
  }
  return {files:result,version:crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex')};
}
