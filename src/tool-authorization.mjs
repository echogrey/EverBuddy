import {groupRole,allowedGroupSkills} from './group-access.mjs';
import {policyFor,canWriteLocal} from './policy.mjs';
import {groupAdminRuntime} from './group-admin-runtime.mjs';

const ownerWorkspaceTools=new Set(['list_local_files','search_local_files','read_local_file','write_local_file','workspace_action']);
export function ownerWorkspaceEnabled(config,{appId,chatId,chatType,senderType,owner,scheduled}){return chatType==='group'&&!scheduled&&senderType==='user'&&owner===true&&config.groupAccess?.find(g=>g.app===appId&&g.chat===chatId)?.ownerWorkspaceAccess===true;}
const permissions={list_local_files:'localFiles',search_local_files:'localFiles',read_local_file:'localFiles',write_local_file:'localFileWrite',write_output_file:'localFileWrite',send_attachment:'localFileWrite',list_folder_files:'documentRead',read_folder_document:'documentRead',append_folder_document:'documentWrite',read_document:'documentRead',list_document_blocks:'documentRead',download_document_media:'documentRead',append_document:'documentWrite',create_document:'documentWrite',verify_created_document_privacy:'documentWrite',get_pending_document_creation:'documentWrite',list_conversation_images:'documentWrite',read_conversation_image:'documentWrite',insert_document_image:'documentWrite',list_archive_images:'documentWrite',save_group_image:'documentWrite',generate_and_send_image:'imageGeneration'};
const toolSkills={browser_action:'meituan-takeaway',get_weather:'weather',list_local_files:'workspace-files',search_local_files:'workspace-files',read_local_file:'workspace-files',write_local_file:'workspace-files',list_folder_files:'feishu-documents',read_folder_document:'feishu-documents',append_folder_document:'feishu-documents',read_document:'feishu-documents',list_document_blocks:'feishu-documents',download_document_media:'feishu-documents',append_document:'feishu-documents',create_document:'feishu-documents',verify_created_document_privacy:'feishu-documents',get_pending_document_creation:'feishu-documents',list_conversation_images:'feishu-documents',read_conversation_image:'feishu-documents',insert_document_image:'feishu-documents',list_archive_images:'group-image-archive',save_group_image:'group-image-archive',list_reminders:'reminders',create_reminder:'reminders',create_recurring_reminder:'reminders',cancel_reminder:'reminders',list_scheduled_tasks:'reminders',create_scheduled_task:'reminders',manage_scheduled_task:'reminders'};
export function authorizeTool(config,context,name,args={}){
 const {appId,chatId,chatType,senderId,senderType,owner,scheduled}=context;
 const role=chatType==='group'&&!scheduled?groupRole(config,{appId,chatId,senderId,senderType,owner}):null;
 if(chatType==='group'&&!scheduled&&!role)throw Error('当前群成员授权已撤销');
 const writeAccess=config.groupAccess?.find(g=>g.app===appId&&g.chat===chatId)?.documentWriteAccess||'all';
 if(chatType==='group'&&['append_document','append_folder_document','create_document','insert_document_image','verify_created_document_privacy'].includes(name)&&((writeAccess==='owner'&&role!=='owner')||(writeAccess==='admin'&&!['owner','admin'].includes(role))))throw Error('当前群角色无文档写入权限');
 if(['list_group_local_skills','read_group_local_skill','list_group_skill_scripts','run_group_skill_script'].includes(name)&&(chatType!=='group'||scheduled))throw Error('仅当前群可读取已授权 Skill');
 if(name==='workspace_action'&&!ownerWorkspaceEnabled(config,context))throw Error('仅本人可操作本群工作区');
 const adminHistory=chatType==='group'&&!scheduled&&senderType==='user'&&!owner&&role==='admin'&&['list_conversation_images','read_conversation_image'].includes(name)&&policyFor(config,'group',{appId,chatId}).documentRead===true&&Boolean(groupAdminRuntime(config,{appId,chatId,chatType,sender:{id:senderId,type:senderType,owner:false},scheduledTask:scheduled}));
 if(name==='read_conversation_image'&&!(chatType==='group'&&!scheduled&&senderType==='user'&&owner&&role==='owner')&&!adminHistory)throw Error('仅本群本人或获准管理员可以读取历史图片');
 if(['get_group_profile','update_group_profile'].includes(name)&&(chatType!=='group'||scheduled))throw Error('仅当前群可管理群配置');
 if(['prepare_group_document_create_review','prepare_group_review','prepare_group_card_review','prepare_group_review_composite','prepare_group_document_review','prepare_group_document_image_review','prepare_group_archive_review','prepare_owner_source_review','prepare_group_image_review','prepare_group_schedule_review','prepare_group_reminder_cancel_review','prepare_group_image_cancel_review','prepare_group_image_schedule_review'].includes(name)&&(chatType!=='group'||scheduled||senderType!=='user'||!owner||role!=='owner'))throw Error('仅本群所有者可以请求私聊审核');
 if(name==='prepare_delegated_image_cancel_review'){if(chatType!=='group'||scheduled||senderType!=='user'||owner||role!=='admin')throw Error('仅获准群管理员可以请求审核');authorizeTool(config,context,'cancel_reminder');authorizeTool(config,context,'generate_and_send_image');}
 if(name==='prepare_delegated_reminder_cancel_review'){if(chatType!=='group'||scheduled||senderType!=='user'||owner||role!=='admin')throw Error('仅获准群管理员可以请求审核');authorizeTool(config,context,'cancel_reminder');}
 if(name==='prepare_group_image_cancel_review'){authorizeTool(config,context,'cancel_reminder');authorizeTool(config,context,'generate_and_send_image');if(args.media?.kind==='archive')authorizeTool(config,context,'save_group_image');if(args.media?.kind==='document_image')authorizeTool(config,context,'insert_document_image');}
 if(name==='prepare_group_reminder_cancel_review')authorizeTool(config,context,'cancel_reminder');
 if(name==='prepare_group_image_schedule_review'){authorizeTool(config,context,'generate_and_send_image');authorizeTool(config,context,'create_scheduled_task');}
 if(name==='prepare_group_review_composite'){if(args.card)authorizeTool(config,context,'send_interactive_card');if(args.media?.kind==='archive')authorizeTool(config,context,'save_group_image');if(args.media?.kind==='document_image')authorizeTool(config,context,'insert_document_image');if(args.schedule)authorizeTool(config,context,'create_scheduled_task');if(args.cancelReminderId)authorizeTool(config,context,'cancel_reminder');}
 if(name==='prepare_group_document_image_review')authorizeTool(config,context,'insert_document_image');
 if(name==='prepare_group_archive_review')authorizeTool(config,context,'save_group_image');
 if(name==='prepare_group_document_create_review')authorizeTool(config,context,'create_document');
 if(name==='prepare_group_document_review')authorizeTool(config,context,'append_document');
 if(name==='prepare_group_image_review')authorizeTool(config,context,'generate_and_send_image');
 if(name==='prepare_group_schedule_review')authorizeTool(config,context,'create_scheduled_task');
 if(['list_owner_groups','list_pending_group_reviews','list_group_task_status','prepare_private_group_review','send_group_message','revise_group_review'].includes(name)&&(chatType!=='p2p'||scheduled||senderType!=='user'||!owner))throw Error('仅本人私聊可准备群消息');
 if(name==='create_recurring_reminder'&&(chatType!=='group'||scheduled||senderType!=='user'||config.groupAccess?.find(g=>g.app===appId&&g.chat===chatId)?.memberRecurringReminders!==true))throw Error('本群未授权成员周期提醒');
 if(['verify_created_document_privacy','get_pending_document_creation'].includes(name)&&(scheduled||senderType!=='user'||(chatType==='group'?!['owner','admin'].includes(role):!owner)))throw Error('只有所有者或群管理员可以核验新建文档');
 if(name==='update_group_profile'&&(senderType!=='user'||!['owner','admin'].includes(role)))throw Error('只有群所有者或管理员可以更新群配置');
 const skills=chatType==='group'?allowedGroupSkills(config,appId,chatId):undefined;
 const skill=name==='read_skill'?args.name:toolSkills[name];
 const ownerHistory=chatType==='group'&&!scheduled&&senderType==='user'&&owner===true&&role==='owner'&&['list_conversation_images','read_conversation_image'].includes(name);
 if(skills&&skill&&!skills.includes(skill)&&!(ownerWorkspaceTools.has(name)&&ownerWorkspaceEnabled(config,context))&&!ownerHistory)throw Error('当前群未授权此技能');
 const policy={...policyFor(config,chatType,{appId,chatId}),...(scheduled?{documentWrite:false,localFileWrite:false,imageGeneration:false}:{})};
 if(ownerWorkspaceTools.has(name)&&ownerWorkspaceEnabled(config,context)){policy.localFiles=true;policy.localFileWrite=true;}if(ownerHistory||adminHistory)policy.documentWrite=true;
 const permission=permissions[name];
 if(permission==='localFileWrite'?!canWriteLocal(policy,chatType):permission&&policy[permission]!==true)throw Error('当前会话的工具权限已关闭');
 return policy;
}

export function groupDocumentPermissionContext(config,context){
 let groupFolderAppendAllowed;
 try{
  authorizeTool(config,context,'append_folder_document');
  groupFolderAppendAllowed=true;
 }catch{groupFolderAppendAllowed=false;}
 return {
  groupFolderAppendAllowed,
  groupDocumentPermissionRules:'询问群文档追加权限时，先依据 groupFolderAppendAllowed 说明当前发起人是否可通过 EverBuddy 请求追加。false 表示桥接授权拒绝，不需要文档链接才能判断。true 只说明通过桥接发起权限检查，仍可能需要审核、验证目标文档及飞书访问。此判断不能说明发起人在飞书客户端的直接编辑权限。只问权限时不执行写入。',
 };
}
