import test from 'node:test';
import assert from 'node:assert/strict';
import {createGroupContainer} from '../src/group-container.mjs';

const finished=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({answer:'hello',tool:'',arguments_json:'{}'})}})+'\n'+JSON.stringify({type:'turn.completed'});
test('configured runtime starts before the member container, and failure stops execution',async()=>{const calls=[];const runner=createGroupContainer({colimaProfile:'group',ensureRuntime:async p=>{calls.push(p)},runDocker:async args=>{calls.push(args[0]);return args.includes('codex')?finished:''},readCodexAuth:()=>Buffer.from('{}')});await runner.run({prompt:'hi'});assert.equal(calls[0],'group');let dockerCalls=0;const failed=createGroupContainer({colimaProfile:'group',ensureRuntime:async()=>{throw Error('offline')},runDocker:async()=>{dockerCalls++}});await assert.rejects(()=>failed.run({prompt:'hi'}),/offline/);assert.equal(dockerCalls,0);});
test('optional proxy tunnel is scoped to the proxy container and always closed',async()=>{let closed=0;const calls=[];const runner=createGroupContainer({colimaProfile:'group',proxyBridge:true,ensureRuntime:async()=>{},getProxyPort:()=>1234,openTunnel:async()=>({port:4321,close:()=>closed++}),runDocker:async args=>{calls.push(args);return args.includes('codex')?finished:''},readCodexAuth:()=>Buffer.from('{}')});await runner.run({prompt:'hi'});const proxy=calls.find(a=>a[0]==='run'),member=calls.find(a=>a[0]==='create');assert.equal(proxy[proxy.indexOf('--network')+1],'host');assert.equal(member[member.indexOf('--network')+1],'none');assert.equal(closed,1);});
test('member reconnect notice is tolerated only when the turn later completes',async()=>{const reconnect=JSON.stringify({type:'error',message:'Reconnecting... 2/5 (request timed out)'});for(const [output,success] of [[reconnect+'\n'+finished,true],[reconnect+'\n'+finished.split('\n')[0],false],[JSON.stringify({type:'error',message:'Reconnecting... fatal error'})+'\n'+finished,false]]){const runDocker=async args=>args.includes('codex')?output:'';const run=()=>createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('{}')}).run({prompt:'hi'});if(success)assert.equal((await run()).answer,'hello');else await assert.rejects(run);}});
test('member container uses an unnetworked, read-only container with ephemeral authentication and cleans up',async()=>{
 const calls=[];const secret=Buffer.from('synthetic-auth');
 const runDocker=async(args,options)=>{calls.push({args,options});return args.includes('codex')?finished:''};
 const runner=createGroupContainer({runDocker,readCodexAuth:()=>secret});
 assert.equal((await runner.run({prompt:'group content'})).answer,'hello');
 const create=calls.find(x=>x.args[0]==='create').args;
 assert.equal(create[create.indexOf('--network')+1],'none');assert.ok(create.includes('--read-only'));
 assert.ok(create.includes('--cap-drop'));assert.ok(create.filter(x=>x.startsWith('type=')).every(x=>x.startsWith('type=volume,')));
 assert.ok(calls.some(x=>x.options.input===secret));assert.ok(calls.every(x=>!x.args.join(' ').includes('synthetic-auth')));
 const model=calls.find(x=>x.args.includes('codex')).args;assert.ok(model.includes('read-only'));assert.ok(model.includes('features.shell_tool=false'));assert.ok(model.includes('features.code_mode=false'));assert.ok(model.includes('features.code_mode_only=false'));
 assert.equal(calls.filter(x=>x.args[0]==='rm').length,2);assert.ok(calls.some(x=>x.args[0]==='volume'&&x.args[1]==='rm'));
});
test('member container cleans up and refuses fallback when execution fails',async()=>{
 const calls=[];const runDocker=async(args)=>{calls.push(args);if(args.includes('codex'))throw Error('synthetic failure');return ''};
 await assert.rejects(createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('x')}).run({prompt:'hi'}),/synthetic failure/);
 assert.equal(calls.filter(x=>x[0]==='rm').length,2);assert.ok(calls.some(x=>x[0]==='volume'&&x[1]==='rm'));
});
test('group search is disabled by default and enabled only by explicit policy',async()=>{
 const models=[];const runDocker=async(args)=>{if(args.includes('codex')){models.push(args);return finished}return ''};const runner=createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('{}')});
 await runner.run({prompt:'first'});await runner.run({prompt:'second',webSearchEnabled:true});await runner.run({prompt:'third',webSearchEnabled:false});
 assert.ok(models[0].includes('web_search="disabled"'));assert.ok(models[1].includes('web_search="live"'));assert.ok(models[2].includes('web_search="disabled"'));
});
test('quota errors from the isolated model are recognizable and do not claim completion',async()=>{const runDocker=async(args)=>args.includes('codex')?JSON.stringify({type:'turn.failed',error:{code:'usage_limit_reached'}}):'';await assert.rejects(createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('{}')}).run({prompt:'hi'}),e=>e.code==='codex_quota_exhausted');});
test('completed empty or malformed result retries once only when no tool action has occurred',async()=>{for(const invalid of ['', 'not json',JSON.stringify({answer:'',tool:'',arguments_json:'{}'})]){let calls=0;const runDocker=async args=>{if(!args.includes('codex'))return '';calls++;return calls===1?JSON.stringify({type:'item.completed',item:{type:'agent_message',text:invalid}})+'\n'+JSON.stringify({type:'turn.completed'}):finished};const r=await createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('{}')}).run({prompt:'hi',allowFormatRetry:true});assert.equal(r.answer,'hello');assert.equal(calls,2);}let calls=0;const runDocker=async args=>{if(!args.includes('codex'))return '';calls++;return JSON.stringify({type:'turn.completed'})};await assert.rejects(createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('{}')}).run({prompt:'hi',allowFormatRetry:false}),/有效回复/);assert.equal(calls,1);});
test('quota or incomplete model execution is never retried as a format error',async()=>{for(const response of [JSON.stringify({type:'turn.failed',error:{code:'usage_limit_reached'}}),JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'bad'}})]){let calls=0;const runDocker=async args=>{if(!args.includes('codex'))return '';calls++;return response};await assert.rejects(createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('{}')}).run({prompt:'hi'}));assert.equal(calls,1);}});

test('an empty valid response after a tool action is returned for the caller to reconcile',async()=>{let calls=0;const output=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({answer:'',tool:'',arguments_json:'{}'})}})+'\n'+JSON.stringify({type:'turn.completed'});const runDocker=async args=>{if(!args.includes('codex'))return '';calls++;return output};const result=await createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('{}')}).run({prompt:'hi',allowFormatRetry:false});assert.equal(result.answer,'');assert.equal(calls,1);});
test('each completed ephemeral model attempt reports only validated usage, including a format retry',async()=>{let calls=0;const observed=[],runDocker=async args=>{if(!args.includes('codex'))return '';calls++;const text=calls===1?'not json':JSON.stringify({answer:'ok',tool:'',arguments_json:'{}'});return JSON.stringify({type:'item.completed',item:{type:'agent_message',text}})+'\n'+JSON.stringify({type:'turn.completed',usage:{input_tokens:calls*10,cached_input_tokens:2,output_tokens:1}})};const result=await createGroupContainer({runDocker,readCodexAuth:()=>Buffer.from('{}')}).run({prompt:'hi',onUsage:u=>observed.push(u)});assert.equal(result.answer,'ok');assert.deepEqual(observed.map(x=>[x.input_tokens,x.usage_scope]),[[10,'turn'],[20,'turn']]);});
test('failed model output exposes actionable model or quota errors without echoing payloads',async()=>{const {containerModelFailure}=await import('../src/group-container.mjs');const event=JSON.stringify({type:'turn.failed',error:{message:JSON.stringify({error:{code:'model_not_found',subreason:'model_not_in_accessible_catalog',message:'private payload'}})}});const model=containerModelFailure(event);assert.match(model.message,/镜像版本/);assert.doesNotMatch(model.message,/private payload/);const quota=containerModelFailure(JSON.stringify({type:'turn.failed',error:{code:'usage_limit_reached'}}));assert.equal(quota.code,'codex_quota_exhausted');assert.match(containerModelFailure('not json').message,/隔离容器执行失败/);assert.match(containerModelFailure(JSON.stringify({type:'item.completed',item:{text:'model_not_found'}})).message,/隔离容器执行失败/);});

test('per-chat reasoning effort reaches the member CLI, with validation and no implicit override',async()=>{
 const args=[];
 const runner=createGroupContainer({runDocker:async cmd=>{if(cmd.includes('codex')){args.push(cmd);return finished}return ''},readCodexAuth:()=>Buffer.from('fixture')});
 await runner.run({prompt:'hello',reasoningEffort:'medium'});
 await runner.run({prompt:'hello'});
 assert.ok(args[0].includes('model_reasoning_effort="medium"'));
 assert.ok(!args[1].some(s=>s.startsWith('model_reasoning_effort=')));
 await assert.rejects(runner.run({prompt:'hello',reasoningEffort:'invalid'}),/推理强度/);
});
