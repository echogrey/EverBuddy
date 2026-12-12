import {defaultBotMessages,reserveBotRound} from './bot-access.mjs';
export function verifiedNativeMentions(response,{messageId,chatId,ids,threadId=''}={}){if(!messageId||!chatId||!Array.isArray(ids)||!ids.length)return false;return response?.items?.some(m=>m.message_id===messageId&&m.chat_id===chatId&&!m.deleted&&(!threadId||m.thread_id===threadId)&&Array.isArray(m.mentions)&&ids.every(id=>m.mentions.some(mention=>mention.id===id)))===true;}
export function mentionTargets(state,chatId,configured=[]){const targets=new Map();for(const entries of Object.entries(state.history||{}).filter(([key])=>key.endsWith(':'+chatId)).map(([,v])=>v))for(const h of entries){const s=h.sender;if(s?.id&&s.id!=='assistant')targets.set(s.id,{id:s.id,name:s.name||s.id,type:s.type||'user'});}for(const [id,b]of Object.entries(state.observedBots||{}))if(b.chatId===chatId)targets.set(id,{id,name:b.name||id,type:'bot'});for(const [id,m]of Object.entries(state.mentionDirectory?.[chatId]||{}))targets.set(id,m);for(const t of configured)targets.set(t.id,{id:t.id,name:t.name,type:state.observedBots?.[t.id]?.chatId===chatId||targets.get(t.id)?.type==='bot'?'bot':t.type,aliases:t.aliases});return [...targets.values()];}
export function prepareMention({state,chatId,ids,text,botOpenId,policy=defaultBotMessages,configured=[],now=Date.now()}){
 if(!state.groups?.includes(chatId))throw Error('主动提及仅限已启用的群');if(!Array.isArray(ids)||ids.length<1||ids.length>10||ids.some(id=>typeof id!=='string'||!/^ou_[a-zA-Z0-9]+$/.test(id))||typeof text!=='string'||!text.trim()||text.length>4000)throw Error('提及对象或内容无效');
 const unique=[...new Set(ids)];const known=mentionTargets(state,chatId,configured);for(const id of unique){if(id===botOpenId)throw Error('不能主动提及自己');const t=known.find(x=>x.id===id);if(!t)throw Error('对象尚未在此群被识别');if(t.type==='bot'&&(!policy.enabled||!policy.allowlist.includes(id)))throw Error('对方机器人未在已启用的白名单中');}
 if(unique.some(id=>known.find(t=>t.id===id).type==='bot')&&!reserveBotRound(state,chatId,policy,now))throw Error('机器人对话额度已用完或尚在冷却，请稍后或由真人@开始新一轮');
 const safeText=text.replace(/<\/?at\b[^>]*>/gi,'');return unique.map(id=>'<at user_id="'+id+'"></at>').join(' ')+' '+safeText;
}

// Before a reviewed notification, verify the recipients still belong to this
// group. A partial or inaccessible member list cannot authorize delivery.
export async function verifyMentionMembers({api,chatId,ids,authorize=()=>true}){
 if(!chatId||!Array.isArray(ids)||!ids.length||ids.some(id=>!/^ou_[A-Za-z0-9]+$/.test(id)))throw Error('提及对象无效');
 const required=new Set(ids),seen=new Set();let page='';
 for(let i=0;i<100;i++){
  if(authorize()!==true)throw Error('提及或群授权已变化');
  const query=new URLSearchParams({member_id_type:'open_id',page_size:'100',...(page?{page_token:page}:{})});const data=await api.request('/im/v1/chats/'+encodeURIComponent(chatId)+'/members?'+query);
  if(!Array.isArray(data.items)||typeof data.has_more!=='boolean')throw Error('无法核验本群成员');
  for(const member of data.items)if(member?.member_id_type==='open_id'&&typeof member.member_id==='string')required.delete(member.member_id);
  if(authorize()!==true)throw Error('提及或群授权已变化');if(!required.size)return true;
  if(!data.has_more)break;const next=data.page_token;if(typeof next!=='string'||!next||seen.has(next))throw Error('无法完整核验本群成员');seen.add(next);page=next;
 }
 throw Error('提及对象不在当前群或无法核验');
}

export async function verifyMentionRecipients({api,chatId,mentions,authorize=()=>true}){
 if(!Array.isArray(mentions)||!mentions.length||mentions.some(x=>!x||!['user','bot'].includes(x.type)||!/^ou_[A-Za-z0-9]+$/.test(x.id||'')))throw Error('提及对象无效');
 const humanIds=mentions.filter(x=>x.type==='user').map(x=>x.id);if(humanIds.length)await verifyMentionMembers({api,chatId,ids:humanIds,authorize});
 if(authorize()!==true)throw Error('提及或群授权已变化');return true;
}
