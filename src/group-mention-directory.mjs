// Group-local identities are configuration data, not global contacts or grants.
export function normalizeMentionName(value){return String(value).trim().normalize('NFC').toLowerCase().replace(/ß/gu,'ss').replace(/ς/gu,'σ').normalize('NFC')}
export function validateMentionDirectory(targets){
 if(!Array.isArray(targets)||targets.length>200)throw Error('群提及身份目录无效');
 const ids=new Set(),names=new Set();
 for(const t of targets){
  if(!t||typeof t!=='object'||Array.isArray(t)||Object.keys(t).some(k=>!['id','name','aliases','type'].includes(k))||!/^ou_[A-Za-z0-9]+$/.test(t.id||'')||ids.has(t.id)||!['user','bot'].includes(t.type)||typeof t.name!=='string'||!t.name.trim()||t.name.length>100||/[\r\n\0<>|]/.test(t.name)||!Array.isArray(t.aliases)||t.aliases.length>30)throw Error('群提及身份无效');
  ids.add(t.id);
  if(t.aliases.some(alias=>typeof alias==='string'&&alias.includes(',')))throw Error('群提及别名不能包含逗号');
  for(const name of [t.name,...t.aliases]){if(typeof name!=='string'||!name.trim()||name.length>100||/[\r\n\0<>|]/.test(name))throw Error('群提及名称无效');const key=normalizeMentionName(name);if(names.has(key))throw Error('群提及名称或别名重复');names.add(key)}
 }
 return true;
}

// Model output is data: only resolve markers against this group's known names,
// and only when the original human request explicitly asks to notify them.
export function resolveMentionDraft({text,request,explicitIds=[],targets=[]}){
 if(typeof text!=='string'||typeof request!=='string'||!Array.isArray(explicitIds)||!Array.isArray(targets))throw Error('提及请求无效');
 const pattern=/\[\[mention:([^\]\n]{1,100})\]\]/gu,matches=[...text.matchAll(pattern)];if(!matches.length)return null;
 if(!/(?:@|\bat\b|提及|通知|提醒|转告|告诉|叫|联系)/iu.test(request)||/(?:不要|别|不必|无需|不用|暂不|不想).{0,15}(?:@|\bat\b|提及|通知|提醒|转告|告诉|叫|联系)/iu.test(request))throw Error('请明确要求提及本群对象');
 const selected=new Map(),names=new Map();for(const target of targets){for(const n of [target.name,...(target.aliases||[])]){const key=normalizeMentionName(n);if(!names.has(key))names.set(key,target);else if(names.get(key)?.id!==target.id)names.set(key,null)}}
 const content=text.replace(pattern,(_all,name)=>{const target=names.get(normalizeMentionName(name));if(!target||!/^ou_[A-Za-z0-9]+$/.test(target.id||''))throw Error('提及对象不在本群或名称不唯一');const mentioned=explicitIds.includes(target.id)||[target.name,...(target.aliases||[])].some(n=>n&&normalizeMentionName(request).includes(normalizeMentionName(n)));if(!mentioned)throw Error('原请求未明确指定提及对象');selected.set(target.id,{id:target.id,name:target.name,type:target.type,aliases:target.aliases||[]});return target.name;});
 if(selected.size>10)throw Error('提及对象过多');return {content,mentions:[...selected.values()]};
}

export function resolveStableMentionDraft({initialTargets,currentTargets,...request}){
 if(typeof request.text==='string'&&request.text.includes('[[mention:')&&JSON.stringify(currentTargets)!==JSON.stringify(initialTargets))throw Error('群提及身份在任务期间发生变化，请重新提出请求');
 return resolveMentionDraft({...request,targets:currentTargets});
}
