import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {root} from './config.mjs';

export function localProxyPort(appRoot=root){
 const config=JSON.parse(fs.readFileSync(path.join(appRoot,'.private/network.json'),'utf8'));
 const value=Object.entries(config).find(([key,v])=>/^https_proxy$/i.test(key)&&typeof v==='string'&&v)?.[1];
 let url;try{url=new URL(value)}catch{throw Error('群隔离网络代理未配置')}
 if(url.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||!url.port||url.pathname!=='/'||url.search||url.hash)throw Error('群隔离仅支持本机无认证 HTTP 代理');
 return Number(url.port);
}
export function openColimaTunnel({profile,port,spawnChild=spawn,signal}={}){
 if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(profile||'')||!Number.isInteger(port)||port<1||port>65535)throw Error('群隔离通道配置无效');
 const instance=profile==='default'?'colima':'colima-'+profile,sshConfig=path.join(os.homedir(),'.colima','_lima',instance,'ssh.config');
 return new Promise((resolve,reject)=>{
  let settled=false,buffer='',timer;const child=spawnChild('/usr/bin/ssh',['-F',sshConfig,'-o','ControlMaster=no','-o','ControlPath=none','-o','ExitOnForwardFailure=yes','-T','-v','-R',`127.0.0.1:0:127.0.0.1:${port}`,'lima-'+instance,'cat'],{stdio:['pipe','ignore','pipe']});
  child.stdin.on('error',()=>{});const close=()=>{process.removeListener('exit',onExit);child.stdin.end()};const onExit=()=>child.kill('SIGTERM');
  const fail=()=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',fail);close();child.kill('SIGTERM');reject(Error('群隔离网络通道建立失败'))};
  timer=setTimeout(fail,10000);signal?.addEventListener('abort',fail,{once:true});if(signal?.aborted)return fail();child.once('error',fail);child.once('exit',()=>{if(!settled)fail()});child.stderr.on('data',data=>{if(settled)return;buffer+=data.toString();if(buffer.length>16000)return fail();const m=buffer.match(/Allocated port (\d+) for remote forward/);if(!m)return;const remote=Number(m[1]);if(remote<1||remote>65535)return fail();settled=true;clearTimeout(timer);signal?.removeEventListener('abort',fail);process.once('exit',onExit);resolve({port:remote,close});});
 });
}
