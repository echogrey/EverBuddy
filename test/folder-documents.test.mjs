import test from 'node:test';import assert from 'node:assert/strict';import {listFolderFiles,verifyFolderDocument} from '../src/folder-documents.mjs';import {authorizeTool} from '../src/tool-authorization.mjs';import fs from 'node:fs';
const policy={documentRead:true,documentWrite:true,folderDocumentRead:true,folderDocumentWrite:true,allowedFolders:['root']};
function api(){const calls=[];return {calls,async request(url){const q=new URL('https://example.test'+url).searchParams;calls.push(q.get('folder_token'));if(q.get('folder_token')!=='root')throw Error('unexpected folder');return q.get('page_token')?{files:[{type:'docx',token:'doc-b',name:'B'}],has_more:false}:{files:[{type:'docx',token:'doc-a',name:'A'},{type:'shortcut',token:'trick',name:'shortcut'},{type:'folder',token:'sub',name:'sub'}],has_more:true,next_page_token:'next'}}}}
test('folder listing and per-use membership checks remain within explicit folder',async()=>{
 const a=api();const page=await listFolderFiles({api:a,policy,folder:'root'});assert.deepEqual(page.files.map(x=>x.token),['doc-a','sub']);assert.equal(page.page_token,'next');assert.equal(await verifyFolderDocument({api:a,policy,folder:'root',document:'doc-b'}),'doc-b');assert.deepEqual(a.calls,['root','root','root']);
 await assert.rejects(verifyFolderDocument({api:a,policy,folder:'root',document:'trick'}),/直接子项/);await assert.rejects(verifyFolderDocument({api:a,policy,folder:'outside',document:'doc-a'}),/白名单/);await assert.rejects(verifyFolderDocument({api:a,policy,folder:'sub',document:'doc-a'}),/白名单/);
});
test('legacy folders do not grant read or append without explicit switches',async()=>{
 const a=api();await assert.rejects(listFolderFiles({api:a,policy:{...policy,folderDocumentRead:undefined},folder:'root'}),/未开启/);await assert.rejects(verifyFolderDocument({api:a,policy:{...policy,folderDocumentWrite:false},folder:'root',document:'doc-a',write:true}),/未开启/);assert.equal(a.calls.length,0);
});
test('folder pagination and missing membership fail closed',async()=>{
 const looping={request:async()=>({files:[],has_more:true,next_page_token:'same'})};await assert.rejects(verifyFolderDocument({api:looping,policy,folder:'root',document:'doc'}),/分页无效/);
 const broken={request:async()=>({files:[],has_more:true})};await assert.rejects(verifyFolderDocument({api:broken,policy,folder:'root',document:'doc'}),/分页无效/);
});
test('folder tools follow group member and skill revocation',()=>{
 const c=JSON.parse(fs.readFileSync(new URL('../config/buddy.example.json',import.meta.url)));c.groupAccess=[{app:'main',chat:'group',membersMode:'allowlist',admins:[],members:['member'],bots:[],skills:['feishu-documents'],policy:{...c.policies.group,...policy,allowAllDocuments:false,allowedDocuments:[]}}];const ctx={appId:'main',chatId:'group',chatType:'group',senderId:'member',senderType:'user'};
 assert.doesNotThrow(()=>authorizeTool(c,ctx,'read_folder_document'));c.groupAccess[0].skills=[];assert.throws(()=>authorizeTool(c,ctx,'read_folder_document'),/技能/);c.groupAccess[0].skills=['feishu-documents'];c.groupAccess[0].members=[];assert.throws(()=>authorizeTool(c,ctx,'read_folder_document'),/撤销/);
});
