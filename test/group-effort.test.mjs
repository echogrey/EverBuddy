import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createAgent} from '../src/agent.mjs';
import {validate} from '../src/config.mjs';

test('ordinary group reasoning overrides do not leak across chats or into private messages',async()=>{
 const config=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));
 config.reasoningEffort='low';
 config.groupAccess=[{app:'main',chat:'social',membersMode:'all',members:[],admins:[],bots:[],reasoningEffort:'medium'}];
 validate(config);
 const efforts=[];
 const agent=createAgent('main','fake',{loadSettings:()=>config,syncAuth:()=>{},makeCodex:()=>({startThread(opts){
   efforts.push(opts.modelReasoningEffort);
   return {runStreamed:async()=>({events:[{type:'item.completed',item:{type:'agent_message',text:'ok'}},{type:'turn.completed'}]})};
 }})});
 for(const [chatType,chatId] of [['group','social'],['group','other'],['p2p','social']]){
  await agent.run('hi',{chatType,chatId,sender:{type:'user',id:'owner',owner:true}});
 }
 assert.deepEqual(efforts,['medium','low',undefined]);
 config.groupAccess[0].reasoningEffort='invalid';assert.throws(()=>validate(config),/推理强度/);
});
