import {incomingScope} from './incoming-scope.mjs';
import {syncCodexAuth} from './codex-auth.mjs';
import {asQuotaError} from './quota-errors.mjs';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import crypto from 'node:crypto';import {Codex} from '@openai/codex-sdk';import {root,loadConfig} from './config.mjs';
export function collectGenerated(home,threadId,destination){
 if(!/^[a-zA-Z0-9-]+$/.test(threadId||''))throw Error('图片生成未建立有效会话');
 const dir=path.join(home,'generated_images',threadId);if(!fs.existsSync(dir))throw Error('图片工具没有生成可交付文件');
 const generatedBase=fs.realpathSync(path.join(home,'generated_images'));if(!fs.realpathSync(dir).startsWith(generatedBase+path.sep))throw Error('图片会话目录异常');
 const files=fs.readdirSync(dir).filter(n=>/\.(png|webp|jpg|jpeg)$/i.test(n));if(!files.length)throw Error('图片工具没有生成可交付文件');
 const source=path.join(dir,files[0]);const real=fs.realpathSync(source);if(!real.startsWith(fs.realpathSync(dir)+path.sep)||!fs.statSync(real).isFile())throw Error('图片输出路径异常');if(fs.statSync(real).size>20*1024*1024)throw Error('图片超过飞书发送大小限制');
 fs.mkdirSync(destination,{recursive:true,mode:0o700});const output=path.join(destination,crypto.randomUUID()+path.extname(source));fs.copyFileSync(real,output,fs.constants.COPYFILE_EXCL);return output;
}
export function copyReferenceImages({images=[],appId,chatId,destination,appRoot=root}){
 if(!Array.isArray(images)||images.length>10)throw Error('参考图片数量无效');if(!images.length)return [];
 const base=incomingScope(appRoot,appId,chatId),realBase=fs.realpathSync(base),result=[];
 for(const [index,file] of images.entries()){if(typeof file!=='string')throw Error('参考图片路径无效');const stat=fs.lstatSync(file),real=fs.realpathSync(file);if(stat.isSymbolicLink()||!stat.isFile()||stat.nlink!==1||stat.size>12000000||!real.startsWith(realBase+path.sep))throw Error('参考图片不在本会话允许范围');const target=path.join(destination,'reference-'+index+path.extname(real));fs.copyFileSync(real,target,fs.constants.COPYFILE_EXCL);result.push({type:'local_image',path:target});}return result;
}
export async function completedImageThread(events){
 let threadId,completed=false;for await(const event of events){if(event.type==='thread.started')threadId=event.thread_id;if(event.type==='turn.completed'){completed=true;break;}if(event.type==='turn.failed')throw asQuotaError(event.error)||Error(event.error?.message||'图片生成失败');if(event.type==='error')throw asQuotaError(event)||Error(event.message||'图片生成失败');}
 if(!completed)throw Error('图片生成未正常完成');return threadId;
}
export async function generateImage(prompt,{signal,images=[],appId='',chatId=''}={}){
 const settings=loadConfig();const id=crypto.randomUUID();const home=path.join(root,'.private/image-workers',id);fs.mkdirSync(home,{recursive:true,mode:0o700});
 syncCodexAuth(home);
 const networkFile=path.join(root,'.private/network.json');const network=fs.existsSync(networkFile)?JSON.parse(fs.readFileSync(networkFile,'utf8')):{};const working=path.join(home,'workspace');fs.mkdirSync(working);
 const codex=new Codex({codexPathOverride:path.join(root,'node_modules/.bin/codex'),env:{...network,PATH:process.env.PATH,HOME:os.homedir(),CODEX_HOME:home},config:{features:{image_generation:true,shell_tool:false,plugins:false,remote_plugin:false,skill_search:false},apps:{_default:{enabled:false}},project_doc_max_bytes:0}});
 const thread=codex.startThread({workingDirectory:working,skipGitRepoCheck:true,sandboxMode:'read-only',approvalPolicy:'never',model:settings.model,modelReasoningEffort:'low',webSearchMode:'disabled'});
 const references=copyReferenceImages({images,appId,chatId,destination:working});const input=[{type:'text',text:'使用内置 image_gen.imagegen / imagegen 工具生成一张图片。不得用SVG、代码或文字代替。只使用随消息提供的参考图片，不调用其他工具。只生成，不发送。用户画图要求：'+prompt},...references];const {events}=await thread.runStreamed(input,{signal:signal||AbortSignal.timeout(480000)});
 const threadId=await completedImageThread(events);return collectGenerated(home,threadId,path.join(root,'artifacts/generated'));
}
