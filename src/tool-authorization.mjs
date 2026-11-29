import {groupRole,allowedGroupSkills} from './group-access.mjs';
import {policyFor,canWriteLocal} from './policy.mjs';

const permissions={list_local_files:'localFiles',search_local_files:'localFiles',read_local_file:'localFiles',write_local_file:'localFileWrite',write_output_file:'localFileWrite',send_attachment:'localFileWrite',list_folder_files:'documentRead',read_folder_document:'documentRead',append_folder_document:'documentWrite',read_document:'documentRead',list_document_blocks:'documentRead',download_document_media:'documentRead',append_document:'documentWrite',create_document:'documentWrite',list_conversation_images:'documentWrite',insert_document_image:'documentWrite',list_archive_images:'documentWrite',save_group_image:'documentWrite',generate_and_send_image:'imageGeneration'};
const toolSkills={browser_action:'meituan-takeaway',get_weather:'weather',list_local_files:'workspace-files',search_local_files:'workspace-files',read_local_file:'workspace-files',write_local_file:'workspace-files',list_folder_files:'feishu-documents',read_folder_document:'feishu-documents',append_folder_document:'feishu-documents',read_document:'feishu-documents',list_document_blocks:'feishu-documents',download_document_media:'feishu-documents',append_document:'feishu-documents',create_document:'feishu-documents',list_conversation_images:'feishu-documents',insert_document_image:'feishu-documents',list_archive_images:'group-image-archive',save_group_image:'group-image-archive',list_reminders:'reminders',create_reminder:'reminders',cancel_reminder:'reminders',list_scheduled_tasks:'reminders',create_scheduled_task:'reminders',manage_scheduled_task:'reminders'};
export function authorizeTool(config,context,name,args={}){
 const {appId,chatId,chatType,senderId,senderType,owner,scheduled}=context;
 if(chatType==='group'&&!scheduled&&!groupRole(config,{appId,chatId,senderId,senderType,owner}))throw Error('当前群成员授权已撤销');
 const skills=chatType==='group'?allowedGroupSkills(config,appId,chatId):undefined;
 const skill=name==='read_skill'?args.name:toolSkills[name];
 if(skills&&skill&&!skills.includes(skill))throw Error('当前群未授权此技能');
 const policy={...policyFor(config,chatType,{appId,chatId}),...(scheduled?{documentWrite:false,localFileWrite:false,imageGeneration:false}:{})};
 const permission=permissions[name];
 if(permission==='localFileWrite'?!canWriteLocal(policy,chatType):permission&&policy[permission]!==true)throw Error('当前会话的工具权限已关闭');
 return policy;
}
