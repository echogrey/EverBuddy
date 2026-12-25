import crypto from 'node:crypto';
import {CronExpressionParser} from 'cron-parser';
import {authorizeTool} from './tool-authorization.mjs';
import {mentionTargets} from './mentions.mjs';
export function authorizeRecurringReminder(job,{config,store}){
 if(job?.reminder?.recurring!==true&&job?.reminder?.explicitMentions!==true)return true;
 const current=config.schedules?.find(x=>x.id===job.id);if(!current?.enabled||JSON.stringify(current)!==JSON.stringify(job)||!config.apps?.some(a=>a.id===job.app&&a.enabled)||!store.groups?.includes(job.chatId))throw Error('周期提醒的任务或群授权已变化');
 const senderId=job.reminder.senderId,owner=store.users?.includes(senderId)===true;if(job.reminder.explicitMentions===true&&config.groupAccess?.find(g=>g.app===job.app&&g.chat===job.chatId)?.oneTimeReminderMentionPolicy!=='explicit')throw Error('单次提醒提及策略已变化');authorizeTool(config,{appId:job.app,chatId:job.chatId,chatType:'group',senderId,senderType:'user',owner,scheduled:false},job.reminder.recurring?'create_recurring_reminder':'create_reminder');
 if(job.topicId&&store.topics?.[job.topicId]?.chatId!==job.chatId)throw Error('周期提醒的话题已失效');const targets=mentionTargets(store,job.chatId,config.groupAccess?.find(g=>g.app===job.app&&g.chat===job.chatId)?.mentionTargets||[]);if((job.mentions||[]).some(id=>!targets.some(t=>t.id===id&&t.type==='user')))throw Error('周期提醒的提及对象已变化');return true;
}
export function authorizeMigratedGroupReminder(job,{config,store}){
 if(job?.migrationGuard===undefined)return true;const guard=job.migrationGuard,current=config.schedules?.find(x=>x.id===job.id),group=config.groupAccess?.find(g=>g.app===job.app&&g.chat===job.chatId);
 if(guard?.type!=='group-reminder'||typeof guard.ownerId!=='string'||!current?.enabled||JSON.stringify(current)!==JSON.stringify(job)||!config.apps?.some(a=>a.id===job.app&&a.enabled)||!store.groups?.includes(job.chatId)||!store.users?.includes(guard.ownerId)||!group?.admins?.includes(guard.ownerId)||(Array.isArray(group?.skills)&&!group.skills.includes('reminders')))throw Error('迁移群提醒的任务、群或所有者授权已变化');
 if(job.topicId&&store.topics?.[job.topicId]?.chatId!==job.chatId)throw Error('迁移群提醒的话题已失效');const targets=mentionTargets(store,job.chatId,config.groupAccess?.find(g=>g.app===job.app&&g.chat===job.chatId)?.mentionTargets||[]);if((job.mentions||[]).some(id=>!targets.some(t=>t.id===id&&t.type==='user')))throw Error('迁移群提醒的提及对象已变化');return true;
}
export async function verifyRecurringMembers(job,{api,authorize}){
 if(job?.reminder?.recurring!==true&&job?.reminder?.explicitMentions!==true&&job?.migrationGuard?.type!=='group-reminder')return true;if(job?.reminder?.explicitMentions===true&&!job.reminder.recurring&&!job.mentions?.length){authorize();return true}const required=new Set([job.reminder?.recurring||job.reminder?.explicitMentions?job.reminder.senderId:job.migrationGuard.ownerId,...(job.mentions||[])]),seen=new Set();let token='';
 for(let page=0;page<100;page++){authorize();const q=new URLSearchParams({member_id_type:'open_id',page_size:'100',...(token?{page_token:token}:{})}),data=await api.request('/im/v1/chats/'+encodeURIComponent(job.chatId)+'/members?'+q);if(!Array.isArray(data.items)||typeof data.has_more!=='boolean')throw Error('无法核验周期提醒的群成员');for(const m of data.items)if(m?.member_id_type==='open_id'&&typeof m.member_id==='string')required.delete(m.member_id);if(!required.size){authorize();return true}if(!data.has_more)break;const next=data.page_token;if(typeof next!=='string'||!next||seen.has(next))throw Error('无法完整核验周期提醒的群成员');seen.add(next);token=next;}
 throw Error('周期提醒创建者或提及对象不再是本群成员');
}
// Resolve the requester only in the recipient position. Never append them
// implicitly: one message can also contain a separate reminder for someone else.
function addressesRequester(text,targets){
 const input=String(text||'').normalize('NFKC').replace(/\s+/gu,'');
 for(const match of input.matchAll(/提醒|通知|叫醒/gu)){
  if(/(?:别|不要|不用|不必|无需|不想|禁止|取消|不再|不)再?$/.test(input.slice(0,match.index))&&!input.slice(0,match.index).endsWith('分别'))continue;
  const recipients=input.slice(match.index+match[0].length).replace(/^[:：@]/,'');
  if(/^我(?!的|们|方|家|司|组|同事|朋友)/u.test(recipients))return true;
  for(const t of targets){
   if(t.type!=='user'||!t.name)continue;
   const name=t.name.normalize('NFKC').replace(/\s+/gu,'');
   if(name.length>=2&&recipients.startsWith(name)&&/^(?:和|与|跟|、|还有)我(?!的|们|方|家|司|组|同事|朋友)/u.test(recipients.slice(name.length)))return true;
  }
 }
 return false;
}

export function reminderAction({context,action,args={},load,save,state={},targets=[],now=new Date()}){
 const {scope,senderId,senderType,sourceId}=context;
 if(!senderId||senderType==='bot')throw Error('定时提醒仅向当前真人用户开放');
 const config=load();
 const scoped=j=>j.reminder&&j.app===scope.app&&j.chatId===scope.chat&&(j.topicId||'')===(scope.topic||'')&&j.reminder.senderId===senderId;
 const ownedLegacy=j=>context.owner===true&&j.app===scope.app&&j.chatId===scope.chat&&(j.topicId||'')===(scope.topic||'')&&((scope.type==='private'&&j.legacyReminder?.origin==='private-reminder')||(scope.type==='group'&&(j.legacyReminder?.origin==='group-reminder'||j.migrationGuard?.type==='group-reminder')&&(!j.migrationGuard?.ownerId||j.migrationGuard.ownerId===senderId)));
 const describe=j=>({id:j.id,text:j.prompt,run_at:j.runAt,...((j.reminder?.recurring||((j.legacyReminder||j.migrationGuard?.type==='group-reminder')&&!j.runAt))?{cron:j.cron,next_at:state[j.id]?.nextAt||null}:{}),...(Array.isArray(j.mentions)?{mentions:j.mentions}:{}),timezone:j.timezone,status:!j.enabled?'cancelled':state[j.id]?.status||'pending',topic_id:j.topicId||''});
 if(action==='list'){
  const visibility=scope.type==='group'?config.groupAccess?.find(g=>g.app===scope.app&&g.chat===scope.chat)?.reminderVisibility||'own':'own';
  const visible=j=>{if(j.app!==scope.app||j.chatId!==scope.chat)return false;
   if(scope.type==='private'&&j.legacyReminder?.origin==='private-reminder')return context.owner===true&&(j.topicId||'')===(scope.topic||'');
   if(visibility==='own')return scoped(j)||ownedLegacy(j);if(!(j.reminder||j.legacyReminder?.origin==='group-reminder'||j.migrationGuard?.type==='group-reminder'))return false;return visibility==='group'||(j.topicId||'')===(scope.topic||'')};
  return {now:now.toISOString(),timezone:'Asia/Shanghai',visibility,reminders:config.schedules.filter(visible).map(describe).slice(-100)};
 }
 if(action==='cancel'){
  const j=config.schedules.find(j=>j.id===args.id&&(scoped(j)||ownedLegacy(j)));if(!j)throw Error('提醒不存在或不属于你在当前会话/话题的提醒');
  if((j.reminder?.recurring||((j.legacyReminder||j.migrationGuard?.type==='group-reminder')&&!j.runAt))?state[j.id]?.status==='running':state[j.id]?.onceClaimed||['running','completed','failed','skipped','interrupted'].includes(state[j.id]?.status))throw Error('提醒已开始处理或结束，不能取消');
  j.enabled=false;save(config);return {cancelled:true,...describe(j)};
 }
 if(action==='createRecurring'){
  if(scope.type!=='group'||context.recurringAllowed!==true||context.scheduled||senderType!=='user'||typeof sourceId!=='string'||!sourceId)throw Error('本群未授权成员周期提醒');
  const text=String(args.text||'').trim(),cron=args.cron,tz=args.timezone,mentions=args.mentions||[];if(!text||text.length>1000||/<\/?at\b|@_user_/i.test(text)||typeof cron!=='string'||cron.trim().split(/\s+/).length!==5||typeof tz!=='string'||!tz)throw Error('周期提醒内容、时间或时区无效');
  new Intl.DateTimeFormat('en',{timeZone:tz}).format(now);const it=CronExpressionParser.parse(cron,{tz,currentDate:now});const next=it.next().toDate();let previous=next;for(let i=0;i<100;i++){const following=it.next().toDate();if(following-previous<300000)throw Error('周期提醒最小间隔为5分钟');previous=following;}
  if(!Array.isArray(mentions)||mentions.length>10||new Set(mentions).size!==mentions.length||mentions.some(id=>typeof id!=='string'||!/^ou_[A-Za-z0-9]+$/.test(id)||!targets.some(t=>t.id===id&&t.type==='user')))throw Error('提及对象须为本群已识别的真人');
  const signature=JSON.stringify([text,cron,tz,mentions]),duplicate=config.schedules.find(j=>scoped(j)&&j.enabled&&j.reminder?.recurring&&j.reminder.sourceId===sourceId&&j.reminder.signature===signature);if(duplicate)return {created:true,existing:true,...describe(duplicate),next_at:next.toISOString()};
  if(config.schedules.filter(j=>scoped(j)&&j.enabled&&!state[j.id]?.onceClaimed).length>=20)throw Error('当前会话最多保留20条待执行提醒');
  const j={id:'reminder-'+crypto.randomUUID(),name:'提醒：'+text.slice(0,40),enabled:true,type:'message',app:scope.app,chatId:scope.chat,topicId:scope.topic||'',cron,timezone:tz,prompt:text,mentions,reminder:{senderId,sourceId,createdAt:now.toISOString(),recurring:true,signature}};config.schedules.push(j);save(config);return {created:true,...describe(j),next_at:next.toISOString(),offline_policy:'服务需在线；错过超过5分钟的周期不补发。'};
 }
 if(action!=='create')throw Error('未知提醒操作');
 const text=String(args.text||'').trim();if(!text||text.length>1000||/<\/?at\b|@_user_/i.test(text))throw Error('提醒内容须为1至1000字且不能包含原生提及标记');
 const policy=scope.type==='group'?config.groupAccess?.find(g=>g.app===scope.app&&g.chat===scope.chat)?.oneTimeReminderMentionPolicy||'requester':'requester',explicit=scope.type==='group'&&policy==='explicit',provided=args.mentions||[];
 if(!Array.isArray(provided)||provided.length>10||new Set(provided).size!==provided.length)throw Error('提及对象无效');
 if(!explicit&&provided.length)throw Error('当前会话不允许指定提醒提及对象');
 if(explicit&&provided.some(id=>{
  const person=targets.find(t=>t.id===id&&t.type==='user');
  if(typeof id!=='string'||!/^ou_[A-Za-z0-9]+$/.test(id)||!person)return true;
  if((context.explicitMentionIds||[]).includes(id))return false;
  if(id===senderId&&senderType==='user'&&addressesRequester(context.originalText,targets))return false;
  const name=String(person.name||'').trim(),matches=targets.filter(t=>t.type==='user'&&t.name===name);
  return name.length<2||matches.length!==1||!String(context.originalText||'').includes(name);
 }))throw Error('提及对象须为本轮明确指定的本群真人');
 const mentions=scope.type==='group'?(explicit?provided:[senderId]):[];
 if((args.run_at!==undefined)===(args.delay_seconds!==undefined))throw Error('指定明确时间或延迟秒数，二选一');
 let at;
 if(args.delay_seconds!==undefined){if(!Number.isInteger(args.delay_seconds)||args.delay_seconds<10||args.delay_seconds>31536000)throw Error('延迟须为10秒至365天');at=new Date(now.getTime()+args.delay_seconds*1000);}
 else{if(typeof args.run_at!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(args.run_at))throw Error('时间须含时区，如2026-11-03T11:00:00+08:00');at=new Date(args.run_at);}
 if(!Number.isFinite(at.getTime())||at<=now)throw Error('提醒时间已过或无效，请确认新的未来时间，不能自动改到明天');
 if(at-now>31536000000)throw Error('首版提醒最多提前365天');
 const duplicate=config.schedules.find(j=>scoped(j)&&j.enabled&&j.reminder.sourceId===sourceId&&j.prompt===text&&JSON.stringify(j.mentions||[])===JSON.stringify(mentions)&&(args.delay_seconds!==undefined?j.reminder.delaySeconds===args.delay_seconds:j.runAt===at.toISOString()));
 if(duplicate)return {created:true,existing:true,...describe(duplicate)};
 if(config.schedules.filter(j=>scoped(j)&&j.enabled&&!state[j.id]?.onceClaimed).length>=20)throw Error('当前会话最多保留20条待执行提醒');
 const j={id:'reminder-'+crypto.randomUUID(),name:'提醒：'+text.slice(0,40),enabled:true,type:'message',app:scope.app,chatId:scope.chat,topicId:scope.topic||'',cron:'0 0 * * *',timezone:'Asia/Shanghai',runAt:at.toISOString(),prompt:text,...(scope.type==='group'?{mentions}:{}),reminder:{senderId,sourceId,createdAt:now.toISOString(),...(explicit?{explicitMentions:true}:{}),...(args.delay_seconds!==undefined?{delaySeconds:args.delay_seconds}:{})}};
 config.schedules.push(j);save(config);return {created:true,...describe(j),offline_policy:'服务需在线；错过超过5分钟则跳过，不会自动补发或重新下单。'};
}
