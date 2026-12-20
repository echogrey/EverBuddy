import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileCutoverHistory} from '../src/cutover-reconcile.mjs';

const message=(id,chat,time,sender='ou_user')=>({message_id:id,chat_id:chat,create_time:String(time),msg_type:'text',sender:{id:sender,id_type:'open_id'},body:{content:'PRIVATE CONTENT'}});
function options(api){return {api,appId:'main',chats:['oc_one'],startMs:1000,endMs:9000,oldSeen:{om_old:10},newSeen:{om_new:20},bufferEntries:[{app:'main',event:{message:{message_id:'om_buffer',chat_id:'oc_one'}}}],ownAppId:'cli_self',authorize:()=>true};}

test('cutover reconciliation paginates and reports evidence without message contents',async()=>{
 const api={request:async route=>route.includes('page_token=next')?{items:[message('om_buffer','oc_one',4000),message('om_self','oc_one',5000,'cli_self')],has_more:false}:{items:[message('om_old','oc_one',2000),message('om_new','oc_one',3000),message('om_missing','oc_one',3500)],has_more:true,page_token:'next'}};
 const result=await reconcileCutoverHistory(options(api)),rows=result.results[0].messages;
 assert.equal(rows.length,4);assert.equal(rows.find(x=>x.messageId==='om_old').seenOld,true);assert.equal(rows.find(x=>x.messageId==='om_new').seenNew,true);assert.equal(rows.find(x=>x.messageId==='om_buffer').buffered,true);assert.equal(rows.find(x=>x.messageId==='om_missing').seenOld,false);assert.doesNotMatch(JSON.stringify(result),/PRIVATE CONTENT/);assert.match(result.note,/不等于完成/);
});

test('incomplete or cross-chat history and revoked permission fail closed',async()=>{
 const one=options({request:async()=>({items:[],has_more:true,page_token:'same'})});await assert.rejects(reconcileCutoverHistory(one),/分页不完整/);
 const two=options({request:async()=>({items:[message('om_wrong','oc_other',2000)],has_more:false})});await assert.rejects(reconcileCutoverHistory(two),/范围无法核验/);
 let allowed=true;const three=options({request:async()=>{allowed=false;return {items:[],has_more:false}}});three.authorize=()=>allowed;await assert.rejects(reconcileCutoverHistory(three),/授权已变化/);
});

test('buffered events cannot be silently attributed to a different chat',async()=>{
 const x=options({request:async()=>({items:[],has_more:false})});x.bufferEntries[0].event.message.chat_id='oc_other';await assert.rejects(reconcileCutoverHistory(x),/对账范围不一致/);
 x.bufferEntries[0].event.message.chat_id='oc_one';x.bufferEntries[0].app='other';await assert.rejects(reconcileCutoverHistory(x),/对账范围不一致/);
});
