import test from 'node:test';import assert from 'node:assert/strict';
import {validateMentionDirectory,resolveMentionDraft,resolveStableMentionDraft} from '../src/group-mention-directory.mjs';import {mentionTargets,prepareMention} from '../src/mentions.mjs';
const configured=[{id:'ou_alice',name:'Alice',aliases:['阿丽'],type:'user'}];
test('configured names and aliases are unique within each group',()=>{
 assert.equal(validateMentionDirectory(configured),true);
 assert.throws(()=>validateMentionDirectory([...configured,{id:'ou_bob',name:'Bob',aliases:['阿丽'],type:'user'}]),/重复/);
 assert.throws(()=>validateMentionDirectory([{...configured[0],id:'invalid'}]),/无效/);
});
test('configured targets are scoped to their own group and revocation is immediate',()=>{
 const state={groups:['group','other'],history:{},mentionDirectory:{}};
 assert.deepEqual(mentionTargets(state,'group',configured),configured);
 assert.deepEqual(mentionTargets(state,'other'),[]);
 assert.match(prepareMention({state,chatId:'group',ids:['ou_alice'],text:'hello',configured}),/ou_alice/);
 assert.throws(()=>prepareMention({state,chatId:'group',ids:['ou_alice'],text:'hello'}),/尚未/);
});

test('configured metadata cannot downgrade an observed bot and bypass the bot whitelist',()=>{const state={groups:['group'],history:{},observedBots:{ou_bot1:{chatId:'group',name:'Bot'}},mentionDirectory:{}};const configured=[{id:'ou_bot1',name:'Bot',aliases:[],type:'user'}];assert.equal(mentionTargets(state,'group',configured)[0].type,'bot');assert.throws(()=>prepareMention({state,chatId:'group',ids:['ou_bot1'],text:'hello',configured,policy:{enabled:false,allowlist:[]}}),/白名单/);});

test('mention markers require an explicit same-group human request',async()=>{
 const {resolveMentionDraft}=await import('../src/group-mention-directory.mjs');const targets=[...configured,{id:'ou_bob',name:'Bob',aliases:['小波'],type:'user'}];
 assert.deepEqual(resolveMentionDraft({text:'你好 [[mention:阿丽]]',request:'请@阿丽说你好',targets}),{content:'你好 Alice',mentions:[{id:'ou_alice',name:'Alice',type:'user',aliases:['阿丽']}]});
 assert.throws(()=>resolveMentionDraft({text:'[[mention:小波]]',request:'不要@小波',targets}),/明确/);
 assert.throws(()=>resolveMentionDraft({text:'[[mention:小波]]',request:'请@阿丽',targets}),/未明确/);
 assert.throws(()=>resolveMentionDraft({text:'[[mention:别人]]',request:'请@别人',targets}),/本群/);
 assert.equal(resolveMentionDraft({text:'普通文字',request:'请@阿丽',targets}),null);
});

test('reviewed mentions verify live group membership and recheck authorization',async()=>{
 const {verifyMentionMembers}=await import('../src/mentions.mjs');let allowed=true;const api={request:async()=>({items:[{member_id_type:'open_id',member_id:'ou_alice'}],has_more:false})};
 assert.equal(await verifyMentionMembers({api,chatId:'group',ids:['ou_alice'],authorize:()=>allowed}),true);
 await assert.rejects(verifyMentionMembers({api,chatId:'group',ids:['ou_bob'],authorize:()=>allowed}),/当前群/);
 const revoked={request:async()=>{allowed=false;return {items:[{member_id_type:'open_id',member_id:'ou_alice'}],has_more:false}}};
 await assert.rejects(verifyMentionMembers({api:revoked,chatId:'group',ids:['ou_alice'],authorize:()=>allowed}),/授权已变化/);
});
test('same-name ambiguity stays blocked even with three matching identities',()=>{const targets=['ou_one','ou_two','ou_three'].map(id=>({id,name:'Alice',aliases:[],type:'user'}));assert.throws(()=>resolveMentionDraft({text:'[[mention:Alice]]',request:'请@Alice',targets}),/不唯一/)});

test('identity reassignment during model execution cannot redirect a mention',()=>{const changed=[{...configured[0],id:'ou_someoneelse'}];assert.throws(()=>resolveStableMentionDraft({text:'[[mention:阿丽]]',request:'请@阿丽',initialTargets:configured,currentTargets:changed}),/发生变化/);});

test('bot mentions use group authorization while humans require a live membership check',async()=>{const {verifyMentionRecipients}=await import('../src/mentions.mjs');let checks=0;const api={request:async()=>{checks++;return {items:[{member_id_type:'open_id',member_id:'ou_alice'}],has_more:false}}};await verifyMentionRecipients({api,chatId:'group',mentions:[{id:'ou_bot1',type:'bot'},{id:'ou_alice',type:'user'}],authorize:()=>true});assert.equal(checks,1);await verifyMentionRecipients({api,chatId:'group',mentions:[{id:'ou_bot1',type:'bot'}],authorize:()=>true});assert.equal(checks,1);await assert.rejects(verifyMentionRecipients({api,chatId:'group',mentions:[{id:'ou_bot1',type:'bot'}],authorize:()=>false}),/授权已变化/);});
