import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {localDate} from './private-day-history.mjs';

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
export function readPrivateContext(config,{now=Date.now(),timeZone='Asia/Singapore'}={}) {
  const result=[];let size=0;
  const today=localDate(Number(now),config.privateRuntime?.contextDateTimezone||timeZone),yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  const parts={today,yesterday,today_month:today.slice(0,7),yesterday_month:yesterday.slice(0,7)};
  for(const template of config.privateRuntime?.contextFiles||[]) {
    const dated=/\{(?:today|yesterday|today_month|yesterday_month)\}/.test(template),file=template.replace(/\{(today|yesterday|today_month|yesterday_month)\}/g,(_,key)=>parts[key]);
    let bytes;try {const stat=fs.statSync(file);if(!stat.isFile()||stat.size>262144)throw Error();bytes=fs.readFileSync(file);} catch(error) {if(dated&&error.code==='ENOENT')continue;throw Error('本人私聊上下文文件不可读或过大，请检查配置');}
    size+=bytes.length;if(size>1048576)throw Error('本人私聊上下文文件总量过大');
    result.push({file,content:bytes.toString('utf8')});
  }
  return {files:result,version:crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex')};
}

// Prefer the user's configured or PATH-provided CLI. Fresh installs still work
// when only the project's bundled CLI is available; both use the local home.
export function resolvePrivateCodexPath(config,{envPath=process.env.PATH||'',bundledPath}={}){
 if(config.privateRuntime?.codexPath)return config.privateRuntime.codexPath;
 const names=process.platform==='win32'?['codex.exe','codex.cmd','codex']:['codex'];
 for(const directory of envPath.split(path.delimiter)){if(!path.isAbsolute(directory))continue;for(const name of names){const file=path.join(directory,name);try{if(fs.statSync(file).isFile()){fs.accessSync(file,fs.constants.X_OK);return file;}}catch{}}}
 if(!bundledPath)throw Error('未找到本机 Codex，也没有可用的项目内 Codex；请安装或在配置中心指定路径');
 try{fs.accessSync(bundledPath,fs.constants.X_OK);if(!fs.statSync(bundledPath).isFile())throw Error()}catch{throw Error('未找到本机 Codex，也没有可用的项目内 Codex；请安装或在配置中心指定路径')}
 return bundledPath;
}

// Keep absolute user PATH entries for background tasks, but omit transient
// Codex per-turn executables and empty/relative entries.
export function backgroundServicePath(envPath,home,nodeExec){
 const candidates=[path.dirname(nodeExec),...String(envPath||'').split(path.delimiter),path.join(home,'.local/bin'),path.join(home,'.npm-global/bin'),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin'];
 return [...new Set(candidates.filter(x=>path.isAbsolute(x)&&!x.includes('/.codex/tmp/')))].join(path.delimiter);
}
