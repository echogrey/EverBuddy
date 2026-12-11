import {groupAdminRuntime} from './group-admin-runtime.mjs';
import {authorizeTool} from './tool-authorization.mjs';

// Revalidate both the requesting administrator and the paired recipient.
export function authorizeDelegatedGroupHost(d,{config,store,appId,privateChatFor}){
 try{
  if(!d?.delegation||!config.apps.some(x=>x.id===appId&&x.enabled)||!store.groups?.includes(d.group)||!store.users?.includes(d.owner)||typeof d.privateChat!=='string'||!d.privateChat||privateChatFor(d.owner)!==d.privateChat||d.owner!==d.delegation.reviewer||(d.topic&&store.topics?.[d.topic]?.chatId!==d.group))return false;
  const current=groupAdminRuntime(config,{appId,chatId:d.group,chatType:'group',sender:{id:d.delegation.requester,type:'user',owner:false}});
  if(d.kind==='image')authorizeTool(config,{appId,chatId:d.group,chatType:'group',senderId:d.delegation.requester,senderType:'user',owner:false,scheduled:false},'generate_and_send_image');
  if(d.kind==='card')authorizeTool(config,{appId,chatId:d.group,chatType:'group',senderId:d.delegation.requester,senderType:'user',owner:false,scheduled:false},'send_interactive_card');
  if(d.kind==='document')authorizeTool(config,{appId,chatId:d.group,chatType:'group',senderId:d.delegation.requester,senderType:'user',owner:false,scheduled:false},'append_document');
  return JSON.stringify(current)===JSON.stringify(d.delegation);
 }catch{return false;}
}
