import test from 'node:test';
import assert from 'node:assert/strict';
import {createGroupContainer} from '../src/group-container.mjs';

const finished=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({answer:'hello',tool:'',arguments_json:'{}'})}})+'\n'+JSON.stringify({type:'turn.completed'});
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
