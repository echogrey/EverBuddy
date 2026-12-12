// SDK events may omit mentioned_type. Resolve only against this group's known
// identities; a missing or contradictory type must never turn a bot into a user.
export function resolveIncomingMentions({text,mentions,targets,botOpenId}){
 if(typeof text!=='string'||!Array.isArray(mentions)||!Array.isArray(targets))return [];
 const result=[],seen=new Set();for(const m of mentions){const id=m?.id?.open_id,key=m?.key;if(typeof id!=='string'||!/^ou_[A-Za-z0-9]+$/.test(id)||id===botOpenId||typeof key!=='string'||!key||!text.includes(key)||seen.has(id))continue;const matches=targets.filter(t=>t?.id===id&&typeof t.name==='string'&&t.name.trim()&&['user','bot'].includes(t.type));if(matches.length!==1)continue;const target=matches[0];if(m.mentioned_type!==undefined&&m.mentioned_type!==target.type)continue;seen.add(id);result.push({id,key,name:target.name,type:target.type});}return result;
}
