// SDK events may omit mentioned_type. Resolve only against this group's known
// identities; a missing or contradictory type must never turn a bot into a user.
export function resolveIncomingMentions({text,mentions,targets,botOpenId}){
 if(typeof text!=='string'||!Array.isArray(mentions)||!Array.isArray(targets))return [];
 const result=[],seen=new Set();for(const m of mentions){const id=m?.id?.open_id,key=m?.key;if(typeof id!=='string'||!/^ou_[A-Za-z0-9]+$/.test(id)||id===botOpenId||typeof key!=='string'||!key||!text.includes(key)||seen.has(id))continue;const matches=targets.filter(t=>t?.id===id&&typeof t.name==='string'&&t.name.trim()&&['user','bot'].includes(t.type));if(matches.length!==1)continue;const target=matches[0];if(m.mentioned_type!==undefined&&m.mentioned_type!==target.type)continue;seen.add(id);result.push({id,key,name:target.name,type:target.type});}return result;
}

// Only explicitly mentioned IDs are resolved; the member list is not exposed
// to the model. Bots are not inferred from the human-member endpoint.
export async function resolveMentionedMembers({api,chatId,ids,authorize=()=>true}){
 if(!chatId||!Array.isArray(ids)||ids.length>10||ids.some(id=>!/^ou_[A-Za-z0-9]+$/.test(id)))throw Error('群提及身份无效');
 const requested=new Set(ids),found=new Map(),seen=new Set();let page='';if(!requested.size)return [];
 for(let i=0;i<100;i++){
  if(authorize()!==true)throw Error('群授权已变化');const q=new URLSearchParams({member_id_type:'open_id',page_size:'100',...(page?{page_token:page}:{})});const data=await api.request('/im/v1/chats/'+encodeURIComponent(chatId)+'/members?'+q);
  if(!Array.isArray(data.items)||typeof data.has_more!=='boolean')throw Error('无法核验本群成员');
  for(const item of data.items){if(item?.member_id_type!=='open_id'||!requested.has(item.member_id)||item.is_agent!==false||typeof item.name!=='string'||!item.name.trim()||item.name.length>100||/[\r\n\0<>]/.test(item.name))continue;found.set(item.member_id,{id:item.member_id,name:item.name.trim(),type:'user'});}
  if(authorize()!==true)throw Error('群授权已变化');if(found.size===requested.size||!data.has_more)return [...found.values()];const next=data.page_token;if(typeof next!=='string'||!next||seen.has(next))throw Error('无法完整核验本群成员');seen.add(next);page=next;
 }
 throw Error('无法完整核验本群成员');
}
