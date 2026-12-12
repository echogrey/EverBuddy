import test from 'node:test';import assert from 'node:assert/strict';
import {validateMentionDirectory} from '../src/group-mention-directory.mjs';import {mentionTargets,prepareMention} from '../src/mentions.mjs';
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
