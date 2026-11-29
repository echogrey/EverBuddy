// Folder grants are explicit and checked again for every operation. Shortcuts are not followed.
function allowed(policy,folder,write=false){
 if(typeof folder!=='string'||!folder||!policy.allowedFolders?.includes(folder))throw Error('文件夹不在当前会话白名单');
 if(write?!(policy.documentWrite&&policy.folderDocumentWrite):!(policy.documentRead&&policy.folderDocumentRead))throw Error('文件夹文档权限未开启');
}
export async function listFolderFiles({api,policy,folder,pageToken=''}){
 allowed(policy,folder);const params=new URLSearchParams({folder_token:folder,page_size:'100',...(pageToken?{page_token:pageToken}:{})});const data=await api.request('/drive/v1/files?'+params);
 if(!Array.isArray(data.files)||typeof data.has_more!=='boolean'||(data.has_more&&typeof data.next_page_token!=='string'))throw Error('飞书文件夹返回格式无效');
 return {files:data.files.filter(x=>['docx','folder'].includes(x.type)&&typeof x.token==='string'&&typeof x.name==='string').map(x=>({token:x.token,name:x.name,type:x.type,url:x.url||''})),has_more:data.has_more,page_token:data.next_page_token||''};
}
export async function verifyFolderDocument({api,policy,folder,document,write=false}){
 allowed(policy,folder,write);if(typeof document!=='string'||!/^[A-Za-z0-9_-]+$/.test(document))throw Error('文档标识无效');
 let token='',count=0;const seen=new Set();do{if(count++>=100)throw Error('文件夹分页超过上限，请缩小范围');const q=new URLSearchParams({folder_token:folder,page_size:'100',...(token?{page_token:token}:{})});const data=await api.request('/drive/v1/files?'+q);
  if(!Array.isArray(data.files)||typeof data.has_more!=='boolean')throw Error('飞书文件夹返回格式无效');
  if(data.files.some(x=>x.type==='docx'&&x.token===document))return document;
  if(!data.has_more)break;token=data.next_page_token;if(typeof token!=='string'||!token||seen.has(token))throw Error('飞书文件夹分页无效');seen.add(token);
 }while(true);throw Error('文档不是该获准文件夹的直接子项');
}
