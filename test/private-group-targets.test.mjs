import test from 'node:test';
import assert from 'node:assert/strict';
import { asksGroupOverview, matchingGroups, namedDraftTarget, requireNamedGroup } from '../src/private-group-targets.mjs';
import { naturalReviewOrdinal, createGroupReviewQueue } from '../src/group-review.mjs';

test('group aliases identify a unique group and reject overlapping names', () => {
 const targets=[{id:'a',name:'Friends',aliases:['豆豆群']},{id:'b',name:'森林',aliases:['豆豆']}];
 assert.deepEqual(matchingGroups(targets,'森林的任务'),[targets[1]]);
 assert.throws(()=>requireNamedGroup(targets,'豆豆群任务进度','a'),/不明确/);
 assert.throws(()=>requireNamedGroup(targets,'未知群任务进度','a'),/不明确/);
});

test('unqualified overview excludes unknown named groups and negative requests', () => {
 assert.equal(asksGroupOverview('最近群里的任务进度怎么样？'),true);
 assert.equal(asksGroupOverview('火星群任务进度怎么样？'),false);
 assert.equal(asksGroupOverview('不要查群任务进度'),false);
});

test('legacy conversational draft selection supports possessives and ordinal forms', () => {
 assert.equal(namedDraftTarget('就把豆豆群那份发了吧'),'豆豆群');
 assert.equal(namedDraftTarget('把豆豆群的那份发了吧'),'豆豆群');
 assert.equal(namedDraftTarget('不要把豆豆群那份发了吧'),undefined);
 assert.equal(naturalReviewOrdinal('把第一份发了吧'),1);
 assert.equal(naturalReviewOrdinal('把上一份发了吧'),-2);
});

test('group history overview excludes topics whose current authorization is invalid', async () => {
 const store={data:{groups:['a'],history:{'group:a':[{text:'visible'}],'group:ok:a':[{text:'topic visible'}],'group:wrong:a':[{text:'secret'}]}},save(){}};
 const q=createGroupReviewQueue({store,app:'main',privateChatFor:()=> 'private',authorizeGroup:c=>!c.scope.topic||c.scope.topic==='ok',groupLabelFor:()=> '群一'});
 const ctx={scope:{app:'main',type:'private',chat:'private'},senderId:'owner',senderType:'user',owner:true,sourceId:'s',originalText:'最近群里的任务进度怎么样？'};
 const result=await q.recentGroupTasks(ctx,{});
 assert.match(JSON.stringify(result),/topic visible/);
 assert.doesNotMatch(JSON.stringify(result),/secret/);
});

test('a configured alias selects only its own pending draft', async () => {
 const store={data:{groups:['a','b']},save(){}}, sent=[];
 const q=createGroupReviewQueue({store,app:'main',privateChatFor:()=> 'private',authorizeGroup:()=>true,groupLabelFor:id=>id==='a'?'Friends':'Forest',groupAliasesFor:id=>id==='a'?['豆豆群']:['森林群'],sendPrivate:async()=>({message_id:'preview',deliveryVerified:true}),sendGroup:async(chat,text)=>{sent.push({chat,text});return {message_id:'sent',deliveryVerified:true}}});
 const group={scope:{app:'main',type:'group',chat:'a',topic:''},senderId:'owner',senderType:'user',owner:true,sourceId:'s1'};
 const owner={scope:{app:'main',type:'private',chat:'private'},senderId:'owner',senderType:'user',owner:true,originalText:'就把豆豆群那份发了吧'};
 await q.prepare(group,{content:'right'});
 await q.prepare({...group,scope:{...group.scope,chat:'b'},sourceId:'s2'},{content:'wrong'});
 assert.equal((await q.approveNamed(owner)).sent,true);
 assert.deepEqual(sent,[{chat:'a',text:'right'}]);
});
