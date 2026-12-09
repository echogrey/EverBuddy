import fs from 'node:fs';
import {spawn} from 'node:child_process';

function runColima(args,{timeout=120000}={}){
 return new Promise(resolve=>{let done=false;const executable=fs.existsSync('/opt/homebrew/bin/colima')?'/opt/homebrew/bin/colima':'colima';const child=spawn(executable,args,{stdio:'ignore'});const timer=setTimeout(()=>child.kill('SIGKILL'),timeout);const finish=ok=>{if(done)return;done=true;clearTimeout(timer);resolve(ok)};child.on('error',()=>finish(false));child.on('close',code=>finish(code===0));});
}

export function createColimaGuard({run=runColima}={}){
 const pending=new Map();
 return async profile=>{
  if(!profile)return;
  if(typeof profile!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(profile))throw Error('Colima 配置名称无效');
  if(pending.has(profile))return pending.get(profile);
  const task=(async()=>{if(await run(['status','--profile',profile],{timeout:10000}))return;const started=await run(['start','--profile',profile],{timeout:120000});if(!await run(['status','--profile',profile],{timeout:10000}))throw Error(started?'群隔离环境未就绪':'群隔离环境启动失败');})();pending.set(profile,task);
  try{await task}finally{pending.delete(profile)}
 };
}
export const ensureColima=createColimaGuard();
