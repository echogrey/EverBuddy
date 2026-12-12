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
