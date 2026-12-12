import {groupOwnerRuntime} from './group-owner-runtime.mjs';
import {groupRole} from './group-access.mjs';
import {groupAdminRuntime} from './group-admin-runtime.mjs';
import {authorizeTool} from './tool-authorization.mjs';

// Revalidate both the requesting administrator and the paired recipient.
export function authorizeDelegatedGroupHost(d,{config,store,appId,privateChatFor}){
 try{
  if(!d?.delegation||!config.apps.some(x=>x.id===appId&&x.enabled)||!store.groups?.includes(d.group)||!store.users?.includes(d.owner)||typeof d.privateChat!=='string'||!d.privateChat||privateChatFor(d.owner)!==d.privateChat||d.owner!==d.delegation.reviewer||(d.topic&&store.topics?.[d.topic]?.chatId!==d.group))return false;
  const current=groupAdminRuntime(config,{appId,chatId:d.group,chatType:'group',sender:{id:d.delegation.requester,type:'user',owner:false}});
  if(['reminder_cancel','image_cancel'].includes(d.kind)||d.kind==='composite'&&d.composite?.cancelReminder)authorizeTool(config,{appId,chatId:d.group,chatType:'group',senderId:d.delegation.requester,senderType:'user',owner:false,scheduled:false},'cancel_reminder');
  if(['schedule','image_schedule'].includes(d.kind))authorizeTool(config,{appId,chatId:d.group,chatType:'group',senderId:d.delegation.requester,senderType:'user',owner:false,scheduled:false},'create_scheduled_task');
  if(['image','image_schedule','image_cancel'].includes(d.kind))authorizeTool(config,{appId,chatId:d.group,chatType:'group',senderId:d.delegation.requester,senderType:'user',owner:false,scheduled:false},'generate_and_send_image');
  if(d.kind==='card')authorizeTool(config,{appId,chatId:d.group,chatType:'group',senderId:d.delegation.requester,senderType:'user',owner:false,scheduled:false},'send_interactive_card');
  if(d.kind==='document')authorizeTool(config,{appId,chatId:d.group,chatType:'group',senderId:d.delegation.requester,senderType:'user',owner:false,scheduled:false},'append_document');
  return JSON.stringify(current)===JSON.stringify(d.delegation);
 }catch{return false;}
}

// Recheck the correct host grant throughout document read, write and readback.
export function authorizeReviewedDocumentExecution(ctx,d,{config,store,appId,privateChatFor}){
 try{
  if(!config.apps.some(x=>x.id===appId&&x.enabled)||!store.users?.includes(ctx.senderId)||!store.groups?.includes(ctx.scope.chat)||(ctx.scope.topic&&store.topics?.[ctx.scope.topic]?.chatId!==ctx.scope.chat)||!groupRole(config,{appId,chatId:ctx.scope.chat,senderId:ctx.senderId,senderType:'user',owner:true}))return false;
  if(d?.delegation){if(d.kind!=='document'||d.owner!==ctx.senderId||d.group!==ctx.scope.chat||(d.topic||'')!==(ctx.scope.topic||'')||d.sourceId!==ctx.sourceId)return false;return authorizeDelegatedGroupHost(d,{config,store,appId,privateChatFor});}
  return Boolean(groupOwnerRuntime(config,{appId,chatId:ctx.scope.chat,chatType:'group',sender:{id:ctx.senderId,type:'user',owner:true}}));
 }catch{return false;}
}
