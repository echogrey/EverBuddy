// app/chat/sender are derived from the Feishu event and the paired-owner store.
// Legacy configurations without groupAccessDefault preserve the previous behavior.
export function groupRole(config,{appId,chatId,senderId,senderType,owner=false}){
 if(senderType==='user'&&owner===true)return 'owner';
 const rule=config.groupAccess?.find(x=>x.app===appId&&x.chat===chatId);
 if(senderType==='bot')return rule?(rule.bots.includes(senderId)?'bot':null):(config.groupAccessDefault==='owner'?null:'bot');
 if(senderType!=='user')return null;
 if(rule?.admins.includes(senderId))return 'admin';
 const mode=rule?.membersMode||config.groupAccessDefault||'all';
 if(mode==='all'||(mode==='allowlist'&&rule?.members.includes(senderId)))return 'member';
 return null;
}

export function allowedGroupSkills(config,appId,chatId){
 return config.groupAccess?.find(x=>x.app===appId&&x.chat===chatId)?.skills;
}

export function groupContext(config,appId,chatId){
 const group=config.groupAccess?.find(x=>x.app===appId&&x.chat===chatId);
 return {background:group?.background||'',preferences:group?.preferences||'',webSearchEnabled:group?.webSearchEnabled===true};
}
