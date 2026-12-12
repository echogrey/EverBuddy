import crypto from 'node:crypto';
import {groupOwnerRuntime} from './group-owner-runtime.mjs';
import {authorizeTool} from './tool-authorization.mjs';
import {reminderAction} from './reminders.mjs';

export function reviewCancelReminder({ctx,id,commit=false,draft=null,appId,loadConfig,saveConfig,state,authorizeDelegated}){
 const config=loadConfig(),ownerDir=draft?.delegation?(authorizeDelegated(draft)?JSON.stringify(draft.delegation):null):groupOwnerRuntime(config,{appId,chatId:ctx.scope.chat,chatType:'group',sender:{id:ctx.senderId,type:'user',owner:true}});
 if(!ownerDir)throw Error('本人或管理员群本机授权已撤销');
 authorizeTool(config,{appId,chatId:ctx.scope.chat,chatType:'group',senderId:ctx.senderId,senderType:'user',owner:true,scheduled:false},'cancel_reminder');
 const job=config.schedules.find(j=>j.id===id);if(!job?.enabled)throw Error('提醒不存在或已停用');
 const signature=crypto.createHash('sha256').update(JSON.stringify([job,state[id]||null,ownerDir])).digest('hex');
 const actor=draft?.delegation&&job.reminder?.senderId===draft.delegation.requester?{...ctx,owner:false,senderId:draft.delegation.requester}:ctx;
 const result=reminderAction({context:actor,action:'cancel',args:{id},load:()=>structuredClone(config),save:commit?saveConfig:()=>{},state});
 if(commit)return result;return {id:result.id,text:result.text,run_at:result.run_at||null,cron:result.cron||null,timezone:result.timezone||null,signature};
}
