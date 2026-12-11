import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import path from 'node:path';import {findWiki} from './find-feishu-wiki.mjs';
export function findAndReadWiki({title,keyword,run=execFileSync,cli='lark-cli',find=findWiki}={}){
 if(typeof title!=='string'||!title.trim()||title.length>100||typeof keyword!=='string'||!keyword.trim()||keyword.length>200)throw Error('必须提供文档标题关键词和正文关键词');
 const found=find({query:title.trim(),run,cli});if(!found||!Array.isArray(found.matches))throw Error('知识库查询结果无效');
 if(found.matches.length!==1||found.incomplete)return {status:found.incomplete?'incomplete':found.matches.length?'ambiguous':'not_found',matches:found.matches.slice(0,20),incomplete:!!found.incomplete,scope:found.scope};
 const candidate=found.matches[0];if(candidate.docType!=='docx'||!/^[A-Za-z0-9_-]{1,200}$/.test(candidate.documentToken||''))return {status:'unsupported_type',matches:[candidate],scope:found.scope};
 const options={encoding:'utf8',timeout:120000,maxBuffer:4000000,stdio:['ignore','pipe','pipe']};const result=JSON.parse(run(cli,['docs','+fetch','--as','bot','--doc',candidate.documentToken,'--scope','keyword','--keyword',keyword.trim(),'--json'],options));const text=result.data?.document?.content;if(!result.ok||typeof text!=='string')throw Error('已找到候选文档，但机器人无法读取正文');
 return {status:'read',title:candidate.title,wikiToken:candidate.wikiToken,documentToken:candidate.documentToken,revision:result.data.document.revision_id,content:text.slice(0,12000),truncated:text.length>12000,scope:found.scope};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{console.log(JSON.stringify(findAndReadWiki({title:process.argv[2],keyword:process.argv[3]})))}catch(e){console.error(JSON.stringify({status:'error',message:e.message}));process.exitCode=1}}
