import {incrementalThreadUsage} from './usage-report.mjs';
import {asQuotaError} from './quota-errors.mjs';
import {ensureColima} from './group-colima-runtime.mjs';
import {localProxyPort,openColimaTunnel} from './group-colima-tunnel.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';

const outputSchema={type:'object',additionalProperties:false,properties:{answer:{type:'string'},tool:{type:'string'},arguments_json:{type:'string'}},required:['answer','tool','arguments_json']};
export function containerModelFailure(output){
 for(const line of String(output||'').split('\n')){let event;try{event=JSON.parse(line)}catch{continue}if(!['error','turn.failed'].includes(event?.type))continue;const detail=JSON.stringify(event.error||event.message||{});const quota=asQuotaError(detail);if(quota)return quota;if(/model_not_found|model_not_in_accessible_catalog/i.test(detail))return Error('隔离模型不可用：请检查账号模型权限及群成员镜像版本；项目升级后需重建镜像');}
 return Error('隔离容器执行失败，请检查 Docker 和镜像');
}
export function docker(args,{input,signal,timeout=30000,host=''}={}){
 return new Promise((resolve,reject)=>{
  let output='',settled=false;const env={...process.env,...(host?{DOCKER_HOST:host}:{})};
  const child=spawn('docker',args,{env,stdio:['pipe','pipe','pipe']});
  const timer=setTimeout(()=>child.kill('SIGKILL'),timeout);const abort=()=>child.kill('SIGKILL');signal?.addEventListener('abort',abort,{once:true});
  child.stdout.on('data',part=>{output+=part;if(output.length>2000000)child.kill('SIGKILL')});child.stderr.resume();
  child.on('error',()=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(Error('隔离容器无法启动，请检查 Docker 和镜像'))});
  child.on('close',code=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(code!==0)reject(signal?.aborted?signal.reason:(args[0]==='exec'&&args.includes('codex')?containerModelFailure(output):Error('隔离容器执行失败，请检查 Docker 和镜像')));else resolve(output)});
  child.stdin.on('error',()=>{});child.stdin.end(input);
 });
}
function readAuth(){try{return fs.readFileSync(path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'auth.json'))}catch{throw Error('本机 Codex 登录信息不可用，无法启动群成员隔离环境')}}
export function createGroupContainer({runDocker=docker,readCodexAuth=readAuth,image='everbuddy-member:dev',host='',colimaProfile='',proxyBridge=false,ensureRuntime=ensureColima,openTunnel=openColimaTunnel,getProxyPort=localProxyPort}={}){
 return {async run({prompt,model,reasoningEffort,projectSession,images=[],signal,webSearchEnabled=false,allowFormatRetry=true,onUsage=()=>{}}){
  const isolated=projectSession!==undefined;
  if(reasoningEffort!==undefined&&!['low','medium','high'].includes(reasoningEffort))throw Error('群聊推理强度无效');
  if(isolated){
   if(!/^[a-f0-9]{32}$/.test(projectSession?.volume)||projectSession.threadId&&!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(projectSession.threadId))throw Error('项目会话无效');
   webSearchEnabled=false;allowFormatRetry=false;
  }
  const token=crypto.randomBytes(8).toString('hex'),name='everbuddy-member-'+token,proxy=name+'-proxy',volume=name+'-socket';let created=false,proxied=false,volumed=false,tunnel;
  const run=(args,options={})=>runDocker(args,{...options,host});
  try{
   signal?.throwIfAborted();await ensureRuntime(colimaProfile);signal?.throwIfAborted();
   if(proxyBridge){if(!colimaProfile)throw Error('代理通道需要 Colima 配置名称');tunnel=await openTunnel({profile:colimaProfile,port:getProxyPort(),signal});}
   await run(['image','inspect',image],{signal});
   await run(['volume','create',volume],{signal});volumed=true;
   await run(['run','-d','--rm','--name',proxy,'--network',tunnel?'host':'bridge',...(tunnel?['-e','BUDDY_UPSTREAM_PROXY_PORT='+tunnel.port]:[]),'--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','128m','--mount','type=volume,src='+volume+',dst=/run/buddy-proxy',image,'python3','/opt/buddy-proxy/proxy.py'],{signal});proxied=true;
   // Only session history persists. No host directory or project is mounted.
   const storage=isolated?'everbuddy-project-'+projectSession.volume:'';
   if(isolated){
    if(projectSession.threadId)await run(['volume','inspect',storage],{signal});
    else {
     await run(['volume','create',storage],{signal});
     await run(['run','--rm','--network','none','--read-only','--user','0','--cap-drop','ALL','--cap-add','CHOWN','--security-opt','no-new-privileges','--mount','type=volume,src='+storage+',dst=/history',image,'chown','501:1000','/history'],{signal});
    }
   }
   await run(['create','--rm','--name',name,...(isolated?['--mount','type=volume,src='+storage+',dst=/run/codex/sessions']:[]),'--network','none','--mount','type=volume,src='+volume+',dst=/run/buddy-proxy','--read-only','--tmpfs','/run/codex:rw,size=16m,mode=0700,uid=501,gid=1000','--tmpfs','/tmp:rw,size=64m,uid=501,gid=1000','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','128','--memory','768m',image,'sleep','600'],{signal});created=true;
   await run(['start',name],{signal});let ready=false;

   for(let i=0;i<40;i++){try{await run(['exec','--user','501:1000',name,'test','-S','/run/buddy-proxy/provider.sock'],{signal,timeout:3000});ready=true;break}catch(e){if(signal?.aborted)throw signal.reason;await new Promise(resolve=>setTimeout(resolve,100))}}
   if(!ready)throw Error('群成员隔离模型通道未就绪');
   await run(['exec','-d','--user','501:1000',name,'python3','/opt/buddy-proxy/bridge.py'],{signal});
   await run(['exec','-i','--user','501:1000',name,'sh','-c','umask 077; cat > /run/codex/auth.json'],{input:readCodexAuth(),signal});
   await run(['exec','-i','--user','501:1000',name,'sh','-c','cat > /tmp/output-schema.json'],{input:JSON.stringify(outputSchema),signal});
   const imageArgs=[];for(const [i,data] of images.slice(0,10).entries()){
    if(!Buffer.isBuffer(data)||data.length>12000000)throw Error('群图片格式或大小无效');
    const extension=data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'.png':data.subarray(0,3).equals(Buffer.from([255,216,255]))?'.jpg':data.subarray(0,4).toString()==='RIFF'&&data.subarray(8,12).toString()==='WEBP'?'.webp':data.subarray(0,3).toString()==='GIF'?'.gif':null;
    if(!extension)throw Error('群图片格式或大小无效');
    const target='/tmp/group-image-'+i+extension;await run(['exec','-i','--user','501:1000',name,'sh','-c','cat > '+target],{input:data,signal});imageArgs.push('-i',target);
   }
   const args=['exec','-i','--user','501:1000','-e','CODEX_HOME=/run/codex','-e','HOME=/run/codex','-e','HTTPS_PROXY=http://127.0.0.1:3128','-e','HTTP_PROXY=http://127.0.0.1:3128',name,'codex','exec',...(isolated&&projectSession.threadId?['resume']:[]),'--json','--skip-git-repo-check',...(isolated?['-c','sandbox_mode="read-only"','-c','features.multi_agent=false']:['--ephemeral','-s','read-only']),'-c','features.shell_tool=false','-c','features.plugins=false','-c','features.remote_plugin=false','-c','features.skill_search=false','-c','features.code_mode=false','-c','features.code_mode_only=false','-c','web_search="'+(webSearchEnabled===true?'live':'disabled')+'"',...(model?['-m',model]:[]),...(!isolated&&reasoningEffort?['-c','model_reasoning_effort='+JSON.stringify(reasoningEffort)]:[]),'--output-schema','/tmp/output-schema.json',...imageArgs,...(isolated&&projectSession.threadId?[projectSession.threadId]:[]),'-'];
   for(let attempt=0;attempt<(allowFormatRetry?2:1);attempt++){
    const input=attempt?prompt+'\n上一次回复为空或格式无效。请严格按输出 schema 返回非空的回答或有效工具调用，不执行额外操作。':prompt;
    const output=await run(args,{input,signal,timeout:540000});let answer='',complete=false,usage=null,threadId;
    for(const line of output.split('\n').filter(Boolean)){let event;try{event=JSON.parse(line)}catch{throw Error('群成员隔离模型输出格式无效')}if(isolated&&event.type==='thread.started'){
      if(threadId||!event.thread_id||projectSession.threadId&&event.thread_id!==projectSession.threadId)throw Error('项目会话不匹配');
      threadId=event.thread_id;
     }
     const reconnect=event.type==='error'&&/^Reconnecting\.\.\.\s+\d+\/\d+\s+\(request timed out\)$/i.test(event.message||'');if(event.type==='turn.failed'||(event.type==='error'&&!reconnect))throw asQuotaError(event.error||event)||Error('群成员隔离模型执行失败');if(event.type==='item.completed'&&event.item?.type==='agent_message')answer=event.item.text;if(event.type==='turn.completed'){complete=true;usage=event.usage||null;}}
    if(!complete)throw Error('群成员隔离模型未完成');const measured=incrementalThreadUsage(usage,{input_tokens:0,cached_input_tokens:0,output_tokens:0});if(measured)try{onUsage({...measured,usage_scope:'turn'})}catch{/* Telemetry must not interrupt member tasks. */}let result;try{result=JSON.parse(answer)}catch{}const valid=result&&typeof result.answer==='string'&&typeof result.tool==='string'&&typeof result.arguments_json==='string'&&(result.tool||result.answer.trim()||!allowFormatRetry);if(isolated&&(!threadId||!measured))throw Error('项目缺少会话或用量记录');
    if(valid)return isolated?{...result,threadId,usage:measured}:result;
    if(attempt+1===(allowFormatRetry?2:1))throw Error('群成员隔离模型没有返回有效回复');
   }

  }finally{
   if(created)await run(['rm','-f',name],{timeout:15000}).catch(()=>{});
   if(proxied)await run(['rm','-f',proxy],{timeout:15000}).catch(()=>{});
   if(volumed)await run(['volume','rm',volume],{timeout:15000}).catch(()=>{});
   tunnel?.close();
  }
 }};
}
