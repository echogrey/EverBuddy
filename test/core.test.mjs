import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, Bot, splitText } from '../src/core.mjs';

function fixture(t, run = async () => '完成') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsbot-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const sent = [];
  const bot = new Bot({ store, agent: { run }, send: async (...args) => sent.push(args), timeoutMs: 5000 });
  return { dir, store, sent, bot };
}
let sequence = 0;
const event = (text, extra = {}) => ({ sender: { sender_type: 'user', sender_id: { open_id: 'owner' } },
  message: { chat_type: 'p2p', message_type: 'text', chat_id: 'chat', message_id: `m${++sequence}`, content: JSON.stringify({ text }), ...extra } });
const drain = bot => Promise.all([...bot.pending]);

test('paired owner can cancel a pending review from the verified private conversation',async t=>{
 const {bot,store,sent}=fixture(t,async()=>{throw Error('must not run model')});store.data.users=['owner'];bot.appId='main';let cancelled;bot.groupReviews={cancel:(ctx,id)=>{cancelled={ctx,id}}};
 const id='A'.repeat(16);bot.accept(event('取消审核 '+id));await drain(bot);assert.equal(cancelled.id,id);assert.equal(cancelled.ctx.scope.chat,'chat');assert.match(JSON.stringify(sent),/已取消/);
});
test('paired owner can acknowledge an uncertain review without running the agent',async t=>{const {bot,store,sent}=fixture(t,async()=>{throw Error('must not run model')});store.data.users=['owner'];bot.appId='main';let idSeen;bot.groupReviews={acknowledgeUncertain:(ctx,id)=>{idSeen=id}};const id='B'.repeat(16);bot.accept(event('已核对 '+id));await drain(bot);assert.equal(idSeen,id);assert.match(JSON.stringify(sent),/不会自动重发/);});

test('only owner mentions of this bot run in a group, group context stays separate', async t => {
  const calls = [];
  const { bot, store } = fixture(t, async (text, { threadId, onThread }) => {
    calls.push({ text, threadId }); onThread(`thread-${calls.length}`); return 'OK';
  });
  store.data.users = ['owner']; bot.botOpenId = 'our-bot';
  const group = { chat_type: 'group', chat_id: 'group-chat', mentions: [{ key: '@_user_1', id: { open_id: 'our-bot' } }] };
  bot.accept(event('群里普通消息', { chat_type: 'group' }));
  bot.accept(event('@_user_1 别的机器人', { ...group, mentions: [{ key: '@_user_1', id: { open_id: 'other-bot' } }] }));
  const stranger = event('@_user_1 hello', group); stranger.sender.sender_id.open_id = 'stranger';
  bot.accept(stranger); await drain(bot); assert.equal(calls.length, 0);
  bot.accept(event('@_user_1 群任务', group)); await drain(bot);
  bot.accept(event('私聊任务')); await drain(bot);
  bot.accept(event('@_user_1 继续群任务', group)); await drain(bot);
  assert.deepEqual(calls, [{ text: '群任务', threadId: undefined }, { text: '私聊任务', threadId: undefined }, { text: '继续群任务', threadId: 'thread-1' }]);
});
test('pairing is never accepted from a group even when the bot is mentioned', async t => {
  const { bot, store } = fixture(t); bot.botOpenId = 'our-bot';
  bot.accept(event(`@_user_1 /pair ${store.data.pairing}`, { chat_type: 'group', mentions: [{ key: '@_user_1', id: { open_id: 'our-bot' } }] }));
  await drain(bot); assert.deepEqual(store.data.users, []);
});

test('ignores unpaired users and group messages', async t => {
  let calls = 0;
  const { bot, store, sent } = fixture(t, async () => { calls++; });
  bot.accept(event('hello'));
  bot.accept(event(`/pair ${store.data.pairing}`, { chat_type: 'group' }));
  await drain(bot);
  assert.equal(calls, 0); assert.equal(sent.length, 0); assert.deepEqual(store.data.users, []);
});
test('pairing is single-owner, persistent and consumes the code', async t => {
  const { bot, store, dir } = fixture(t);
  const code = store.data.pairing;
  bot.accept(event(`/pair ${code}`)); await drain(bot);
  assert.deepEqual(store.data.users, ['owner']); assert.equal(store.data.pairing, null);
  const other = event(`/pair ${code}`); other.sender.sender_id.open_id = 'stranger';
  bot.accept(other); await drain(bot);
  assert.deepEqual(new Store(dir).data.users, ['owner']);
  assert.equal(new Store(dir).data.ownerPrivateChats.owner,'chat');
});
test('group review confirmation is handled only in the paired owner private chat',async t=>{let modelCalls=0;const {bot,store,sent}=fixture(t,async()=>{modelCalls++;return 'model'});store.data.users=['owner'];bot.appId='main';let approved;bot.groupReviews={approve:async(ctx,id)=>{approved={ctx,id}}};bot.accept(event('确认发送 ABCDEF0123456789'));await drain(bot);assert.equal(approved.id,'ABCDEF0123456789');assert.equal(approved.ctx.scope.chat,'chat');assert.equal(store.data.ownerPrivateChats.owner,'chat');assert.equal(modelCalls,0);assert.match(sent.at(-1)[1],/已按确认发送/);});
test('WS acceptance is immediate, duplicates never run twice, progress and stop work', async t => {
  let calls = 0;
  const { bot, store, sent } = fixture(t, (_text, { signal, onProgress }) => {
    calls++; onProgress('正在处理测试');
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  store.data.users = ['owner'];
  const request = event('长任务');
  assert.equal(bot.accept(request), undefined);
  bot.accept(request);
  await new Promise(resolve => setImmediate(resolve));
  bot.accept(event('/status'));
  bot.accept(event('第二个任务'));
  bot.accept(event('/new'));
  bot.accept(event('/stop'));
  await drain(bot);
  assert.equal(calls, 1);
  assert.equal(store.data.jobs['owner:chat'].status, 'stopped');
  assert(sent.some(x => x[1].includes('正在处理测试')));
  assert(!sent.some(x => x[1].includes('上一项任务还在执行')));
  assert.equal(bot.queueCounts.get('owner:chat'),0);
  assert(sent.some(x => x[1].includes('请先 /stop')));
});
test('thread ID is reused, new clears context', async t => {
  const ids = [];
  const { bot, store } = fixture(t, async (_text, { threadId, onThread }) => {
    ids.push(threadId); onThread('thread-test'); return 'OK';
  });
  store.data.users = ['owner'];
  bot.accept(event('第一条')); await drain(bot);
  bot.accept(event('第二条')); await drain(bot);
  bot.accept(event('/new')); await drain(bot);
  bot.accept(event('第三条')); await drain(bot);
  assert.deepEqual(ids, [undefined, 'thread-test', undefined]);
});
test('durable dedupe survives restart; unfinished task is marked interrupted', t => {
  const { store, dir } = fixture(t);
  assert.equal(store.claim('stable-message'), true);
  store.data.jobs.test = { status: 'running' }; store.save();
  const loaded = new Store(dir);
  assert.equal(loaded.claim('stable-message'), false);
  assert.equal(loaded.data.jobs.test.status, 'interrupted');
});
test('Unicode replies are byte bounded and reconstruct losslessly', () => {
  const text = '中文🙂'.repeat(5000);
  const chunks = splitText(text);
  assert(chunks.every(x => Buffer.byteLength(x) <= 6000));
  assert.equal(chunks.join(''), text);
});
test('only final reply is sent; failed reaction does not block execution', async t => {
  const { bot, store, sent } = fixture(t);
  store.data.users = ['owner'];
  bot.addThinking = async () => { throw new Error('permission denied'); };
  bot.accept(event('task')); await drain(bot);
  assert.deepEqual(sent.map(x => x[1]), ['完成']);
  assert.equal(bot.active.size, 0);
  assert.equal(store.data.jobs['owner:chat'].status, 'needs_review'); // Mock sender provides no delivery receipt.
});
for (const outcome of ['success', 'failure', 'stop']) {
  test('thinking reaction is removed on ' + outcome, async t => {
    const calls = [];
    const { bot, store } = fixture(t, async (_text, { signal }) => {
      if (outcome === 'failure') throw new Error('model failed');
      if (outcome === 'stop') await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      return 'OK';
    });
    store.data.users = ['owner'];
    bot.addThinking = async id => { calls.push(['add', id]); return 'reaction'; };
    bot.removeThinking = async (...args) => calls.push(['remove', ...args]);
    const request = event('task'); bot.accept(request);
    if (outcome === 'stop') { await new Promise(r => setImmediate(r)); bot.accept(event('/stop')); }
    await drain(bot);
    assert.deepEqual(calls, [['add', request.message.message_id], ['remove', request.message.message_id, 'reaction']]);
  });
}
test('a slow reaction does not delay reply and is cleaned up when it arrives', async t => {
  let finish; const removed = [];
  const {bot, store, sent} = fixture(t); store.data.users = ['owner'];
  bot.addThinking = () => new Promise(resolve => { finish = resolve; });
  bot.removeThinking = async (...args) => removed.push(args);
  const request = event('task'); bot.accept(request);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(sent.map(x => x[1]), ['完成']);
  assert.equal(bot.active.size, 0);
  finish('late-reaction'); await drain(bot);
  assert.deepEqual(removed, [[request.message.message_id, 'late-reaction']]);
});
test('allowlist blocks even a valid pairing code from a non-owner', async t => {
  const { bot, store, sent } = fixture(t);
  bot.allowedUsers = ['another-owner'];
  bot.accept(event(`/pair ${store.data.pairing}`)); await drain(bot);
  assert.equal(sent.length, 0); assert.deepEqual(store.data.users, []);
});

test('media is downloaded only for owner and delivered with the bound chat and image', async t => {
  const calls = [];
  const { bot, store } = fixture(t, async (text, options) => { calls.push({text, chatId: options.chatId, images: options.images}); return 'OK'; });
  let downloads = 0;
  bot.prepareMedia = async () => { downloads++; return {text: 'image task', images: ['/tmp/test.png']}; };
  const photo = () => event('', {message_type: 'image', content: JSON.stringify({image_key: 'img'})});
  bot.accept(photo()); await drain(bot); assert.equal(downloads, 0);
  store.data.users = ['owner']; bot.accept(photo()); await drain(bot);
  assert.equal(downloads, 1); assert.deepEqual(calls, [{text:'image task',chatId:'chat',images:['/tmp/test.png']}]);
});
test('failed attachment download never reaches the agent and releases the task', async t => {
  let calls = 0;
  const {bot,store} = fixture(t, async () => {calls++;}); store.data.users=['owner'];
  bot.prepareMedia = async () => {throw new Error('permission denied');};
  bot.accept(event('',{message_type:'file',content:'{"file_key":"file"}'})); await drain(bot);
  assert.equal(calls,0); assert.equal(bot.active.size,0); assert.equal(store.data.jobs['owner:chat'].status,'failed');
});

test('enrolled group shares context across senders, never leaks private context', async t => {
  const calls=[];const {bot,store}=fixture(t,async(text,options)=>{calls.push({text,thread:options.threadId,sender:options.sender,history:options.history});options.onThread('group-thread');return 'OK';});
  store.data.users=['owner'];bot.botOpenId='our-bot';bot.resolveSender=async user=>user==='owner'?'Leo':'Alice';
  const group={chat_type:'group',chat_id:'team',mentions:[{key:'@bot',id:{open_id:'our-bot'}}]};
  const stranger=event('@bot 先发',group);stranger.sender.sender_id.open_id='other';bot.accept(stranger);await drain(bot);assert.equal(calls.length,0);
  bot.accept(event('@bot 你好',group));await drain(bot);
  const other=event('@bot 我是Alice',group);other.sender.sender_id.open_id='other';bot.accept(other);await drain(bot);
  assert.equal(calls[1].thread,'group-thread');assert.equal(calls[1].sender.id,'other');assert.equal(calls[1].sender.name,'Alice');assert.equal(calls[1].history[0].sender.id,'owner');
  const command=event('/new',group);command.sender.sender_id.open_id='other';bot.accept(command);await drain(bot);assert.equal(store.data.threads['group:team'],'group-thread');
  const privateMessage=event('private');privateMessage.sender.sender_id.open_id='other';bot.accept(privateMessage);await drain(bot);assert.equal(calls.length,2);
  bot.accept(event('owner private'));await drain(bot);assert.equal(calls[2].thread,undefined);assert.deepEqual(calls[2].history,[]);
});
test('emotion messages reach agent without losing sender identity', async t=>{
  let received;const {bot,store}=fixture(t,async(text,options)=>{received={text,sender:options.sender};return 'OK';});store.data.users=['owner'];
  bot.prepareMedia=async()=>({text:'用户发送了表情：SMILE',images:[]});bot.accept(event('',{message_type:'emotion',content:'{"emoji_type":"SMILE"}'}));await drain(bot);assert.equal(received.sender.id,'owner');assert.match(received.text,/SMILE/);
});

test('bot messages are distinguished, explicitly continued with mention, and cannot control session',async t=>{
 const calls=[];const {bot,store,sent}=fixture(t,async(text,o)=>{calls.push({text,sender:o.sender});return {text:'OK',mentionBot:true};});store.data.users=['owner'];store.data.groups=['team'];bot.botOpenId='ou_self';bot.botMessages=()=>({enabled:true,allowlist:['ou_other'],maxRounds:3,cooldownSeconds:5});
 const request=()=>{const e=event('@bot hello',{chat_type:'group',chat_id:'team',mentions:[{key:'@bot',id:{open_id:'ou_self'}}]});e.sender={sender_type:'bot',sender_id:{open_id:'ou_other'}};return e;};
 const first=request();bot.accept(first);bot.accept(first);await drain(bot);assert.equal(calls.length,1);assert.equal(calls[0].sender.type,'bot');assert.equal(calls[0].sender.owner,false);assert.match(sent[0][1],/^<at user_id="ou_other"><\/at>/);
 bot.accept(event('@bot /ping',{chat_type:'group',chat_id:'team',mentions:[{key:'@bot',id:{open_id:'ou_self'}}]}));await drain(bot);assert.equal(store.data.botRounds.team.count,0);
 const command=request();command.message.content=JSON.stringify({text:'@bot /new'});bot.accept(command);await drain(bot);assert.equal(calls.length,1);
});

test('trusted mention metadata supplies names and bot types without bypassing whitelist',async t=>{const {bot,store}=fixture(t);store.data.users=['owner'];bot.botOpenId='ou_self';const group={chat_type:'group',chat_id:'team',mentions:[{key:'@bot',id:{open_id:'ou_self'},mentioned_type:'bot',name:'Slo'},{key:'@other',id:{open_id:'ou_other'},mentioned_type:'bot',name:'July'}]};bot.accept(event('@bot hello',group));await drain(bot);assert.deepEqual(store.data.mentionDirectory.team.ou_other,{id:'ou_other',name:'July',type:'bot'});assert.equal(store.data.mentionDirectory.team.ou_self,undefined);});

test('same chat requests queue in order and next receives completed context',async t=>{
 let release;const calls=[];const {bot,store,sent}=fixture(t,async(text,o)=>{calls.push({text,history:o.history});if(text==='first')await new Promise(r=>release=r);return text+' done';});store.data.users=['owner'];
 bot.accept(event('first'));await new Promise(r=>setImmediate(r));bot.accept(event('second'));bot.accept(event('third'));await new Promise(r=>setImmediate(r));assert.equal(calls.length,1);assert.equal(bot.queueCounts.get('owner:chat'),2);release();await drain(bot);assert.deepEqual(calls.map(c=>c.text),['first','second','third']);assert.equal(calls[1].history[1].text,'first done');assert.equal(sent.length,3);
});
test('different chats can process independently',async t=>{
 let release;const calls=[];const {bot,store}=fixture(t,async text=>{calls.push(text);if(text==='slow')await new Promise(r=>release=r);return 'OK';});store.data.users=['owner'];bot.accept(event('slow'));await new Promise(r=>setImmediate(r));bot.accept(event('fast',{chat_id:'other'}));await new Promise(r=>setImmediate(r));assert.deepEqual(calls,['slow','fast']);release();await drain(bot);
});
test('group unmentioned images cached only in enrolled group and hydrated only on explicit request',async t=>{
 const calls=[];const {bot,store}=fixture(t,async(text,o)=>{calls.push({text,images:o.images});return 'OK';});store.data.users=['owner'];store.data.groups=['team'];bot.botOpenId='our-bot';bot.prepareContext=async()=>({text:'referenced photo',images:['/tmp/photo.png']});
 bot.accept(event('',{chat_type:'group',chat_id:'team',message_type:'image',content:'{"image_key":"img"}'}));await drain(bot);assert.equal(calls.length,0);assert.equal(store.data.recentMedia.team.length,1);
 bot.accept(event('@bot 看图片',{chat_type:'group',chat_id:'team',mentions:[{key:'@bot',id:{open_id:'our-bot'}}]}));await drain(bot);assert.deepEqual(calls[0].images,['/tmp/photo.png']);assert.match(calls[0].text,/referenced photo/);
});
test('topic replies bind trigger and isolate histories, threads and control commands',async t=>{
 const calls=[];const {bot,store,sent}=fixture(t,async(text,o)=>{calls.push({text,history:o.history,thread:o.threadId,topic:o.topicId,reply:o.replyToMessageId});o.onThread('thread-'+o.topicId);return 'OK';});store.data.users=['owner'];bot.botOpenId='our-bot';
 const group={chat_type:'group',chat_id:'team',mentions:[{key:'@bot',id:{open_id:'our-bot'}}]};const first=event('@bot topic one',{...group,thread_id:'topic1',root_id:'root1'});bot.accept(first);await drain(bot);bot.accept(event('@bot topic two',{...group,thread_id:'topic2',root_id:'root2'}));await drain(bot);bot.accept(event('@bot main chat',group));await drain(bot);bot.accept(event('@bot continue topic',{...group,thread_id:'topic1',root_id:'root1'}));await drain(bot);
 assert.deepEqual(calls.slice(0,3).map(c=>c.history),[[],[],[]]);assert.equal(calls[3].thread,'thread-topic1');assert.equal(calls[3].history[0].text,'topic one');assert.equal(sent[0][3].replyToMessageId,first.message.message_id);assert.equal(sent[2][3].replyToMessageId,undefined);assert.deepEqual(store.data.topics.topic1,{chatId:'team',rootMessageId:'root1'});
 bot.accept(event('@bot /new',{...group,thread_id:'topic1',root_id:'root1'}));await drain(bot);assert.equal(store.data.history['group:topic1:team'],undefined);assert(store.data.history['group:topic2:team']);
});
test('bot may stay silent, reply without mention, or explicitly continue with mention',async t=>{
 for(const result of [{text:'',silent:true,suppressed:true},{text:'已收到新的结果。',mentionBot:false},{text:'请补充新的数据。',mentionBot:true}]){
  const {bot,store,sent}=fixture(t,async()=>result);bot.botOpenId='our-bot';bot.botMessages=()=>({enabled:true,allowlist:['other-bot'],maxRounds:3,cooldownSeconds:0});store.data.groups=['group-chat'];
  const e=event('@_user_1 新结果',{chat_type:'group',chat_id:'group-chat',mentions:[{key:'@_user_1',id:{open_id:'our-bot'}}]});e.sender={sender_type:'bot',sender_id:{open_id:'other-bot'}};bot.accept(e);await drain(bot);
  if(result.silent)assert.equal(sent.length,0);else{assert.equal(sent.length,1);assert.equal(sent[0][1].includes('<at user_id="other-bot">'),result.mentionBot);}
 }
});
test('bot execution failures do not send error replies that restart a loop',async t=>{const {bot,store,sent}=fixture(t,async()=>{throw Error('model offline');});bot.botOpenId='our-bot';bot.botMessages=()=>({enabled:true,allowlist:['other-bot'],maxRounds:3,cooldownSeconds:0});store.data.groups=['group-chat'];const e=event('@_user_1 new',{chat_type:'group',chat_id:'group-chat',mentions:[{key:'@_user_1',id:{open_id:'our-bot'}}]});e.sender={sender_type:'bot',sender_id:{open_id:'other-bot'}};bot.accept(e);await drain(bot);assert.equal(sent.length,0);});
test('optional daily restore is limited to owner private sessions and rotates across days',async t=>{const calls=[];const {bot,store}=fixture(t,async(text,{threadId,onThread})=>{calls.push({text,threadId});onThread('thread-'+calls.length);return 'ok'});store.data.users=['owner'];bot.privateDaySettings=()=>({enabled:true,timeZone:'UTC'});let reads=0;bot.loadPrivateDay=async()=>{reads++;return 'PRIVATE-DAY-CONTEXT'};const day1=Date.parse('2025-12-01T12:00:00Z'),day2=Date.parse('2025-12-02T12:00:00Z');bot.accept(event('first',{create_time:String(day1)}));await drain(bot);bot.accept(event('second',{create_time:String(day1+1000)}));await drain(bot);bot.accept(event('third',{create_time:String(day2)}));await drain(bot);assert.equal(reads,2);assert.match(calls[0].text,/PRIVATE-DAY-CONTEXT/);assert.doesNotMatch(calls[1].text,/PRIVATE-DAY-CONTEXT/);assert.equal(calls[1].threadId,'thread-1');assert.equal(calls[2].threadId,undefined);});
test('near-full owner private thread rotates only after daily history is recovered',async t=>{const calls=[];const {bot,store}=fixture(t,async(text,{threadId,onThread})=>{calls.push({text,threadId});onThread('thread-'+calls.length);return 'ok'});store.data.users=['owner'];bot.privateDaySettings=()=>({enabled:true,timeZone:'UTC'});bot.shouldRotatePrivate=id=>id==='thread-1';bot.loadPrivateDay=async()=> 'same-day history';const at=Date.parse('2026-12-13T00:00:00Z');bot.accept(event('first',{create_time:String(at)}));await drain(bot);bot.accept(event('second',{create_time:String(at+1000)}));await drain(bot);assert.equal(calls[1].threadId,undefined);assert.match(calls[1].text,/same-day history/);});
test('daily restore is never used for groups or unpaired users',async t=>{const {bot,store}=fixture(t);store.data.users=['owner'];bot.botOpenId='our-bot';bot.privateDaySettings=()=>({enabled:true,timeZone:'UTC'});let reads=0;bot.loadPrivateDay=async()=>{reads++;return 'secret'};bot.accept(event('@_user_1 hi',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'our-bot'}}]}));await drain(bot);const stranger=event('private');stranger.sender.sender_id.open_id='stranger';bot.accept(stranger);await drain(bot);assert.equal(reads,0);});
test('an incomplete daily restore does not start the model or mark the day restored',async t=>{let model=0;const {bot,store}=fixture(t,async()=>{model++;return 'ok'});store.data.users=['owner'];bot.privateDaySettings=()=>({enabled:true,timeZone:'UTC'});bot.loadPrivateDay=async()=>{throw Error('history unavailable')};bot.accept(event('hello'));await drain(bot);assert.equal(model,0);assert.equal(store.data.threadDays?.['owner:chat'],undefined);});
test('group authorization revoked while context is loading blocks model inference',async t=>{let runs=0,allow=true;const {bot,store}=fixture(t,async()=>{runs++;return 'must not run'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='our-bot';bot.groupAccess=()=>allow?'member':null;bot.prepareContext=async()=>{allow=false;return {text:'group context',images:[]}};const msg=event('@_user_1 hi',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'our-bot'}}]});msg.sender.sender_id.open_id='member';bot.accept(msg);await drain(bot);assert.equal(runs,0);});
test('a group role change during context lookup stops inference with stale privileges',async t=>{let runs=0,role='admin';const {bot,store}=fixture(t,async()=>{runs++;return 'must not run'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='our-bot';bot.groupAccess=()=>role;bot.prepareContext=async()=>{role='member';return {text:'group context',images:[]}};const msg=event('@_user_1 hi',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'our-bot'}}]});msg.sender.sender_id.open_id='member';bot.accept(msg);await drain(bot);assert.equal(runs,0);});
test('group authorization can be rechecked after a downstream execution queue waits',async t=>{let proceed,ran=false,allow=true,seenType='';const gate=new Promise(r=>proceed=r);const {bot,store}=fixture(t,async(_text,{verifyAccess})=>{seenType=typeof verifyAccess;await gate;verifyAccess();ran=true;return 'must not run'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='our-bot';bot.groupAccess=()=>allow?'member':null;const msg=event('@_user_1 hi',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'our-bot'}}]});msg.sender.sender_id.open_id='member';bot.accept(msg);await new Promise(r=>setImmediate(r));allow=false;proceed();await drain(bot);assert.equal(seenType,'function');assert.equal(ran,false);});
test('owner pairing revoked while private history loads blocks model access',async t=>{let runs=0;const {bot,store}=fixture(t,async()=>{runs++;return 'must not run'});store.data.users=['owner'];bot.privateDaySettings=()=>({enabled:true,timeZone:'UTC'});bot.loadPrivateDay=async()=>{store.data.users=[];return 'private history'};bot.accept(event('hello'));await drain(bot);assert.equal(runs,0);});
test('new session explains that enabled private daily history will be restored',async t=>{const {bot,store,sent}=fixture(t);store.data.users=['owner'];bot.privateDaySettings=()=>({enabled:true,timeZone:'UTC'});bot.accept(event('/new'));await drain(bot);assert.match(sent.at(-1)[1],/当天私聊历史/);});
test('owner can confirm a staged image and reminder together in private',async t=>{let modelCalls=0;const {bot,store,sent}=fixture(t,async()=>{modelCalls++;return 'model'});store.data.users=['owner'];bot.appId='main';let received;bot.groupReviews={approve:async(ctx,id)=>{received={ctx,id};return {imageSent:true,scheduled:true,nextAt:'later'}}};bot.accept(event('确认执行 ABCDEF0123456789'));await drain(bot);assert.equal(received.id,'ABCDEF0123456789');assert.match(sent.at(-1)[1],/发送图片并创建定时任务/);assert.equal(modelCalls,0);});
test('natural private approval routes to the pending review without running the model',async t=>{let model=0,approved=0;const {bot,store,sent}=fixture(t,async()=>{model++;return 'wrong'});store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'one'}],approveNatural:async ctx=>{approved++;assert.equal(ctx.originalText,'发吧');return {sent:true}}};bot.accept(event('发吧'));await drain(bot);assert.equal(approved,1);assert.equal(model,0);assert.match(sent.at(-1)[1],/发送到原群/);});
test('authorized human mention of allowlisted bot restores an exhausted bot conversation once',async t=>{
 const {bot,store}=fixture(t);store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='july';bot.botMessages=()=>({enabled:true,allowlist:['other-bot'],maxRounds:2,cooldownSeconds:5});store.data.botRounds={group:{count:2,lastAt:100}};
 const e=event('请继续',{chat_type:'group',chat_id:'group',create_time:String(Date.now()),mentions:[{key:'@other',id:{open_id:'other-bot'}}]});bot.accept(e);assert.equal(store.data.botRounds.group.count,0);store.data.botRounds.group.count=2;bot.accept(e);assert.equal(store.data.botRounds.group.count,2);
 const stranger=event('继续',{chat_type:'group',chat_id:'group',create_time:String(Date.now()),mentions:[{key:'@other',id:{open_id:'other-bot'}}]});stranger.sender.sender_id.open_id='stranger';bot.groupAccess=()=>null;bot.accept(stranger);assert.equal(store.data.botRounds.group.count,2);
 const stale=event('继续',{chat_type:'group',chat_id:'group',create_time:'1',mentions:[{key:'@other',id:{open_id:'other-bot'}}]});store.data.botRounds.group.lastAt=Date.now();bot.accept(stale);assert.equal(store.data.botRounds.group.count,2);
 const wrong=event('继续',{chat_type:'group',chat_id:'group',create_time:String(Date.now()),mentions:[{key:'@unknown',id:{open_id:'unknown'}}]});bot.accept(wrong);assert.equal(store.data.botRounds.group.count,2);
});
test('exhausted bot conversation can recover from a verified recent human request',async t=>{
 let calls=0;const {bot,store}=fixture(t,async()=>{calls++;return 'ok'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='july';bot.botMessages=()=>({enabled:true,allowlist:['peer'],maxRounds:2,cooldownSeconds:5});store.data.botRounds={group:{count:2,lastAt:Date.now()-10000}};bot.freshHumanRequest=async()=> 'fresh-human';
 const e={sender:{sender_type:'bot',sender_id:{open_id:'peer'}},message:{chat_id:'group',chat_type:'group',message_id:'bot-msg',message_type:'text',content:JSON.stringify({text:'hello'}),mentions:[{id:{open_id:'july'}}]}};bot.accept(e);while(bot.pending.size)await Promise.all([...bot.pending]);assert.equal(calls,1);assert.equal(store.data.botRounds.group.humanResetId,'fresh-human');assert.equal(store.data.botRounds.group.count,1);
});
test('recovery refuses a stale result when the group state changes during lookup',async t=>{
 let calls=0,resolve;const {bot,store}=fixture(t,async()=>{calls++;return 'ok'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='july';bot.botMessages=()=>({enabled:true,allowlist:['peer'],maxRounds:2,cooldownSeconds:5});store.data.botRounds={group:{count:2,lastAt:10}};bot.freshHumanRequest=()=>new Promise(r=>resolve=r);
 const e={sender:{sender_type:'bot',sender_id:{open_id:'peer'}},message:{chat_id:'group',chat_type:'group',message_id:'bot-msg',message_type:'text',content:JSON.stringify({text:'hello'}),mentions:[{id:{open_id:'july'}}]}};bot.accept(e);await Promise.resolve();store.data.botRounds.group.lastAt=11;resolve('fresh-human');while(bot.pending.size)await Promise.all([...bot.pending]);assert.equal(calls,0);assert.equal(store.data.botRounds.group.count,2);
});
test('short affirmative refers to a review only when replying to its preview',async t=>{let invoked=0;const {bot,store}=fixture(t);store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'draft'}],approveReferenced:async ctx=>{invoked++;assert.equal(ctx.replyTo,'preview')}};bot.accept(event('可以',{parent_id:'preview'}));await drain(bot);assert.equal(invoked,1);});
test('unrelated request is not consumed by named review approval routing',async t=>{let calls=0;const {bot,store}=fixture(t,async()=>{calls++;return 'normal'});store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'draft'}],approveNamed:async()=>null};bot.accept(event('发给妈妈生日祝福'));await drain(bot);assert.equal(calls,1);});
test('unmatched quoted request remains a normal private task',async t=>{let calls=0;const {bot,store}=fixture(t,async()=>{calls++;return 'normal'});store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'draft'}],approveQuoted:async()=>null};bot.accept(event('发“新内容”那份'));await drain(bot);assert.equal(calls,1)});
test('named review routing accepts an explicitly named group possessive form',async t=>{let invoked=0;const {bot,store}=fixture(t);store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'draft'}],approveNamed:async ctx=>{invoked++;assert.equal(ctx.originalText,'发豆豆群的');return {sent:true}}};bot.accept(event('发豆豆群的'));await drain(bot);assert.equal(invoked,1)});
test('natural private cancellation uses pending review without running the model',async t=>{let model=0,cancelled=0;const {bot,store,sent}=fixture(t,async()=>{model++;return 'wrong'});store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'one'}],cancelNatural:ctx=>{cancelled++;assert.equal(ctx.originalText,'取消这份审核');return {cancelled:true}}};bot.accept(event('取消这份审核'));await drain(bot);assert.equal(cancelled,1);assert.equal(model,0);assert.match(sent.at(-1)[1],/已取消/);});
test('model runtime receives original message timestamp for local-time requests',async t=>{let received;const {bot,store}=fixture(t,async(_text,options)=>{received=options.messageCreatedAt;return 'ok'});store.data.users=['owner'];const e=event('hello',{create_time:'1796184000123'});bot.accept(e);await drain(bot);assert.equal(received,1796184000123);});
test('complete group history avoids duplicating stored chat and keeps current request in history',async t=>{let received;const {bot,store}=fixture(t,async(text,options)=>{received={text,options};return 'ok'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='bot';bot.groupAccess=()=> 'owner';bot.prepareContext=async()=>({text:'当天群历史背景',images:[],quotedText:'引用原文',groupHistoryLoaded:true});const e=event('@_bot 新请求',{chat_type:'group',chat_id:'group',mentions:[{key:'@_bot',id:{open_id:'bot'}}]});bot.accept(e);await drain(bot);assert.deepEqual(received.options.history,[]);assert.equal(received.options.quotedText,'引用原文');assert.match(received.text,/当天群历史背景/);const rows=Object.values(store.data.history).flat();assert.ok(rows.some(x=>x.text.includes('新请求')&&!x.text.includes('当天群历史背景')));});
test('unmentioned authorized group bot images are preloaded without triggering a reply',async t=>{let loaded=0,ran=0;const {bot,store}=fixture(t,async()=>{ran++;return 'wrong'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='bot';bot.groupAccess=({senderId})=>senderId==='friend-bot'?'bot':null;bot.prepareMedia=async()=>{loaded++;return {text:'',images:[]}};const e=event('',{chat_type:'group',chat_id:'group',message_type:'image',content:'{"image_key":"img"}'});e.sender.sender_type='bot';e.sender.sender_id.open_id='friend-bot';bot.accept(e);await drain(bot);assert.equal(loaded,1);assert.equal(ran,0);assert.equal(store.data.recentMedia.group.length,1);});
test('natural private execution reports the reviewed document or archive outcome without running the model',async t=>{let model=0,calls=0;const {bot,store,sent}=fixture(t,async()=>{model++;return 'wrong'});store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'one'}],approveExecutionNatural:async ctx=>{calls++;assert.equal(ctx.originalText,'执行吧');return {documentUpdated:true}}};bot.accept(event('执行吧'));await drain(bot);assert.equal(calls,1);assert.equal(model,0);assert.match(sent.at(-1)[1],/更新群文档/);});
test('natural private archive confirmation reports an archive rather than a group message',async t=>{let model=0;const {bot,store,sent}=fixture(t,async()=>{model++;return 'wrong'});store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'one'}],approveExecutionNatural:async()=>({imageArchived:true})};bot.accept(event('归档吧'));await drain(bot);assert.equal(model,0);assert.match(sent.at(-1)[1],/归档群图片/);});
test('group native mentions are passed as authenticated request metadata',async t=>{let received;const {bot,store}=fixture(t,async(text,options)=>{received=options;return 'done'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='ou_bot';bot.appId='main';bot.accept(event('请提醒 @_user_2',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'ou_bot'},mentioned_type:'bot'},{key:'@_user_2',id:{open_id:'ou_friend'},mentioned_type:'user'}]}));await drain(bot);assert.deepEqual(received.explicitMentionIds,['ou_friend']);});
test('private conversational approval routes through classifier and sends only selected reviewed text',async t=>{const {createGroupReviewQueue}=await import('../src/group-review.mjs');let modelCalls=0;const {bot,store,sent}=fixture(t,async()=>{modelCalls++;return 'wrong'});store.data.users=['owner'];store.data.groups=['group'];bot.appId='main';let selected;bot.groupReviews=createGroupReviewQueue({store,app:'main',privateChatFor:()=> 'chat',authorizeGroup:()=>true,classifyReview:async()=>({decision:'approve',selectedId:selected}),sendPrivate:async()=>({message_id:'preview',deliveryVerified:true}),sendGroup:async(group,text)=>{sent.push([group,text]);return {message_id:'sent',deliveryVerified:true}}});const draft=await bot.groupReviews.prepare({scope:{app:'main',type:'group',chat:'group'},owner:true,senderType:'user',senderId:'owner',sourceId:'source'},{content:'approved content'});selected=draft.id;bot.accept(event('好的，可以发送这份了'));await drain(bot);assert.equal(modelCalls,0);assert.deepEqual(sent[0],['group','approved content']);assert.match(sent.at(-1)[1],/已按确认发送/);});
test('bare affirmative routes to live preview check before normal chat',async t=>{let normal=0,checks=0;const {bot,store,sent}=fixture(t,async()=>{normal++;return 'normal'});store.data.users=['owner'];bot.appId='main';bot.groupReviews={list:()=>[{id:'one'}],approveImmediate:async ctx=>{checks++;assert.ok(ctx.sourceId);return {sent:true}}};bot.accept(event('好，可以'));await drain(bot);assert.equal(checks,1);assert.equal(normal,0);assert.match(sent.at(-1)[1],/发送到原群/);});
test('private history settings receive original message timestamp',async t=>{const {bot,store}=fixture(t);store.data.users=['owner'];let received;bot.privateDaySettings=m=>{received=m?.create_time;return {enabled:true,timeZone:'America/Los_Angeles'}};let zone;bot.loadPrivateDay=async(_m,_s,_at,z)=>{zone=z;return ''};const timestamp=String(Date.parse('2026-11-07T23:10:00Z'));bot.accept(event('hello',{create_time:timestamp}));await drain(bot);assert.equal(received,timestamp);assert.equal(zone,'America/Los_Angeles')});

test('public owner group response sends a native mention and preserves its topic',async t=>{
 const mentions=[{id:'ou_alice',name:'Alice',aliases:['阿丽'],type:'user'}],{bot,store}=fixture(t,async()=>({text:'你好 Alice',nativeMentions:mentions,nativeOwnerDirectory:'/group-owner'}));store.data.users=['owner'];store.data.groups=['group-chat'];bot.botOpenId='our-bot';const delivered=[];bot.sendNativeMention=async(chat,text,targets,topic,authorized)=>{assert.equal(authorized(),true);delivered.push({chat,text,targets,topic});return {message_id:'sent',deliveryVerified:true}};
 bot.accept(event('@_user_1 请@阿丽',{chat_type:'group',chat_id:'group-chat',thread_id:'topic',mentions:[{key:'@_user_1',id:{open_id:'our-bot'}}]}));await drain(bot);assert.equal(delivered.length,1);assert.equal(delivered[0].topic,'topic');assert.equal(delivered[0].targets[0].id,'ou_alice');
});
test('unverified native mention is recorded and not retried',async t=>{
 const {bot,store}=fixture(t,async()=>({text:'你好 Alice',nativeMentions:[{id:'ou_alice',name:'Alice',aliases:[],type:'user'}],nativeOwnerDirectory:'/group-owner'}));store.data.users=['owner'];store.data.groups=['group-chat'];bot.botOpenId='our-bot';let count=0;bot.sendNativeMention=async()=>{count++;return {message_id:'possible',deliveryVerified:false}};const e=event('@_user_1 请@Alice',{chat_type:'group',chat_id:'group-chat',mentions:[{key:'@_user_1',id:{open_id:'our-bot'}}]});bot.accept(e);await drain(bot);bot.accept(e);await drain(bot);assert.equal(count,1);
});

test('SDK mentions without optional type resolve only configured same-group targets for the model',async t=>{
 let received;const {bot,store}=fixture(t,async(_text,options)=>{received=options;return 'done'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='ou_self';bot.groupMentionTargets=chat=>chat==='group'?[{id:'ou_friend',name:'Alice',type:'user'},{id:'ou_robot',name:'Robot',type:'bot'}]:[];
 bot.accept(event('@_user_1 请 @_user_2 和 @_user_3 看看',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'ou_self'}},{key:'@_user_2',id:{open_id:'ou_friend'}},{key:'@_user_3',id:{open_id:'ou_robot'}}]}));await drain(bot);assert.deepEqual(received.explicitMentionIds,['ou_friend']);assert.deepEqual(received.explicitMentionTargetIds,['ou_friend','ou_robot']);assert.deepEqual(received.explicitMentionRefs,[{key:'@_user_2',name:'Alice',type:'user'},{key:'@_user_3',name:'Robot',type:'bot'}]);
});

test('new group installation resolves only explicitly mentioned live humans',async t=>{
 let received;const {bot,store}=fixture(t,async(_text,options)=>{received=options;return 'done'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='ou_self';let lookup;bot.resolveUnknownGroupMentions=async(chat,ids,authorized)=>{assert.equal(authorized(),true);lookup={chat,ids};return [{id:'ou_newuser',name:'Alice',type:'user'},{id:'ou_unasked',name:'Other',type:'user'}]};bot.accept(event('@_user_1 请 @_user_2 看看',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'ou_self'}},{key:'@_user_2',id:{open_id:'ou_newuser'}}]}));await drain(bot);assert.deepEqual(lookup,{chat:'group',ids:['ou_newuser']});assert.deepEqual(received.explicitMentionIds,['ou_newuser']);assert.deepEqual(received.explicitMentionRefs,[{key:'@_user_2',name:'Alice',type:'user'}]);assert.equal(store.data.mentionDirectory.group.ou_unasked,undefined);
});
test('revoking group access while resolving unknown mention prevents model execution',async t=>{
 let called=false;const {bot,store}=fixture(t,async()=>{called=true;return 'done'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='ou_self';bot.resolveUnknownGroupMentions=async()=>{store.data.groups=[];return [{id:'ou_newuser',name:'Alice',type:'user'}]};bot.accept(event('@_user_1 请 @_user_2 看看',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'ou_self'}},{key:'@_user_2',id:{open_id:'ou_newuser'}}]}));await drain(bot);assert.equal(called,false);assert.equal(store.data.mentionDirectory?.group?.ou_newuser,undefined);
});
test('removing the bot mention does not corrupt a longer numbered mention',async t=>{let received,modelText;const {bot,store}=fixture(t,async(text,options)=>{modelText=text;received=options;return 'done'});store.data.users=['owner'];store.data.groups=['group'];bot.botOpenId='ou_self';bot.groupMentionTargets=()=>[{id:'ou_friend',name:'Alice',type:'user'}];bot.accept(event('@_user_1 请 @_user_10 看看',{chat_type:'group',chat_id:'group',mentions:[{key:'@_user_1',id:{open_id:'ou_self'}},{key:'@_user_10',id:{open_id:'ou_friend'}}]}));await drain(bot);assert.match(modelText,/@_user_10/);assert.deepEqual(received.explicitMentionIds,['ou_friend']);});

for (const [stage, message] of [['classifier','好的就发吧'], ['label','发给测试群'], ['adjacent','好']]) {
  test('stop while waiting for private review '+stage+' leaves the draft pending', {timeout:3000}, async t=>{
    const {createGroupReviewQueue}=await import('../src/group-review.mjs');
    let normal=0, deliveries=0, waiting=false, selected, modelSignal;
    const {bot,store,sent}=fixture(t,async()=>{normal++;return 'unexpected'});
    store.data.users=['owner']; store.data.groups=['group']; bot.appId='main';
    const entered=Promise.withResolvers(), resume=Promise.withResolvers();
    async function waitForCheck(which) {
      if (waiting && stage===which) { entered.resolve(); await resume.promise; }
    }
    bot.groupReviews=createGroupReviewQueue({
      store,app:'main',privateChatFor:()=> 'chat',authorizeGroup:()=>true,
      groupLabelFor:async()=>{await waitForCheck('label');return '测试群'},
      immediateReviewReply:async()=>{await waitForCheck('adjacent');return true},
      classifyReview:async(_prompt,_ctx,signal)=>{
        modelSignal=signal;await waitForCheck('classifier');return {decision:'approve',selectedId:selected};
      },
      sendPrivate:async()=>({message_id:'preview',deliveryVerified:true}),
      sendGroup:async()=>{deliveries++;return {message_id:'sent',deliveryVerified:true}}
    });
    const draft=await bot.groupReviews.prepare({scope:{app:'main',type:'group',chat:'group'},
      senderId:'owner',senderType:'user',owner:true,sourceId:'source'},{content:'pending'});
    selected=draft.id;waiting=true;
    bot.accept(event(message)); await entered.promise;
    await bot.handle(event('/new'));
    bot.accept(event('/stop'));resume.resolve();await drain(bot);
    assert.ok(sent.some(x=>x[1].includes('请先 /stop')));
    assert.ok(sent.some(x=>x[1].includes('已请求停止')));
    if(stage==='classifier')assert.equal(modelSignal?.aborted,true);
    assert.equal(normal,0);assert.equal(deliveries,0);
    assert.equal(store.data.groupReviews[selected].status,'pending');
    assert.equal(bot.active.size,0);
  });
}
