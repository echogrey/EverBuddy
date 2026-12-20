// Read-only comparison. A 'seen' record proves admission, not completion or
// delivery; results are evidence for review and must never trigger a replay.
const validChat=id=>typeof id==='string'&&/^oc_[A-Za-z0-9_-]{1,200}$/.test(id);
const validMessage=id=>typeof id==='string'&&/^om_[A-Za-z0-9_-]{1,200}$/.test(id);

export async function reconcileCutoverHistory({api,appId,chats,startMs,endMs,oldSeen={},newSeen={},bufferEntries=[],ownAppId,authorize,signal}){
 if(!api||typeof api.request!=='function'||typeof appId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(appId)||!Array.isArray(chats)||!chats.length||new Set(chats).size!==chats.length||chats.some(id=>!validChat(id))||!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||startMs<0||endMs<startMs||endMs-startMs>86400000||!oldSeen||typeof oldSeen!=='object'||Array.isArray(oldSeen)||!newSeen||typeof newSeen!=='object'||Array.isArray(newSeen)||!Array.isArray(bufferEntries)||typeof ownAppId!=='string'||!ownAppId||typeof authorize!=='function')throw Error('切换对账范围无效');
 const captured=new Set();for(const entry of bufferEntries){const id=entry?.event?.message?.message_id,chat=entry?.event?.message?.chat_id;if(entry?.app!==appId||!validMessage(id)||!chats.includes(chat)||captured.has(id))throw Error('缓冲消息与对账范围不一致');captured.add(id);}
 const results=[];
 for(const chat of chats){
  const check=()=>{signal?.throwIfAborted();if(authorize(chat)!==true)throw Error('会话授权已变化');};
  const rows=[],ids=new Set(),pages=new Set();let page='';
  for(let i=0;i<100;i++){
   check();const params=new URLSearchParams({container_id_type:'chat',container_id:chat,start_time:String(Math.floor(startMs/1000)),end_time:String(Math.floor(endMs/1000)+1),sort_type:'ByCreateTimeAsc',page_size:'50',user_id_type:'open_id',...(page?{page_token:page}:{})});
   const response=await api.request('/im/v1/messages?'+params,{signal});check();
   if(!Array.isArray(response?.items)||response.items.length>50||typeof response.has_more!=='boolean')throw Error('飞书消息分页不完整');
   for(const m of response.items){
    const time=Number(m?.create_time);if(m?.chat_id!==chat||!validMessage(m?.message_id)||!Number.isFinite(time))throw Error('飞书消息范围无法核验');
    if(time<startMs||time>endMs||ids.has(m.message_id))continue;ids.add(m.message_id);
    if(m.sender?.id===ownAppId)continue;
    const seenOld=Object.hasOwn(oldSeen,m.message_id)&&Boolean(oldSeen[m.message_id]),seenNew=Object.hasOwn(newSeen,m.message_id)&&Boolean(newSeen[m.message_id]),buffered=captured.has(m.message_id);
    rows.push({messageId:m.message_id,createdAt:time,type:String(m.msg_type||'unknown').slice(0,40),senderType:String(m.sender?.sender_type||m.sender?.id_type||'unknown').slice(0,40),deleted:m.deleted===true,seenOld,seenNew,buffered});
   }
   if(!response.has_more)break;
   if(typeof response.page_token!=='string'||!response.page_token||pages.has(response.page_token)||i===99)throw Error('飞书消息分页不完整');
   page=response.page_token;pages.add(page);
  }
  check();results.push({chat,messages:rows});
 }
 return {startMs,endMs,results,note:'只核对可读取的会话消息；已认领不等于完成或送达，缺失记录、已删除消息、卡片交互及断线事件均需另核对。'};
}
