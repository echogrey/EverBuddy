import crypto from 'node:crypto';import {docker} from './group-container.mjs';
import {ensureColima} from './group-colima-runtime.mjs';

// The image is trusted, while the script and its input are not. No host mounts,
// Codex credentials, proxy, or network are present in this separate container.
const bootstrap=`import json,sys,subprocess,os
p=json.load(sys.stdin)
with open('/tmp/skill.py','w',encoding='utf-8') as f: f.write(p['source'])
try:
 r=subprocess.run(['python3','-I','/tmp/skill.py',*p['args']],input=p['input'],text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10,env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':'/tmp','LANG':'C.UTF-8'})
 print(json.dumps({'exitCode':r.returncode,'stdout':r.stdout[:32768],'stderr':r.stderr[:4096]}))
except subprocess.TimeoutExpired:
 print(json.dumps({'timeout':True}))
`;
export async function runGroupSkillScript({source,args=[],input='',image,host='',colimaProfile='',signal,runDocker=docker,ensureRuntime=ensureColima}){
 if(typeof source!=='string'||Buffer.byteLength(source)>65536||!Array.isArray(args)||args.length>20||args.some(x=>typeof x!=='string'||x.length>1000)||typeof input!=='string'||Buffer.byteLength(input)>32768)throw Error('Skill 脚本输入无效');
 if(!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,199}$/.test(image||''))throw Error('隔离镜像无效');
 const name='everbuddy-skill-'+crypto.randomBytes(8).toString('hex');let created=false;const run=(a,o={})=>runDocker(a,{...o,host});
 try{
  signal?.throwIfAborted();await ensureRuntime(colimaProfile);signal?.throwIfAborted();
  await run(['create','--name',name,'--network','none','--read-only','--tmpfs','/tmp:rw,noexec,nosuid,size=32m,uid=501,gid=1000','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','32','--memory','128m','--cpus','0.5','--user','501:1000','-i',image,'python3','-I','-c',bootstrap],{signal});created=true;
  const raw=await run(['start','-a','-i',name],{input:JSON.stringify({source,args,input}),signal,timeout:20000});let result;try{result=JSON.parse(raw)}catch{throw Error('Skill 脚本输出格式无效')};if(result.timeout)throw Error('Skill 脚本运行超时');if(!Number.isInteger(result.exitCode)||typeof result.stdout!=='string'||typeof result.stderr!=='string')throw Error('Skill 脚本输出格式无效');return result;
 }finally{if(created)await run(['rm','-f',name],{timeout:15000}).catch(()=>{});}
}
