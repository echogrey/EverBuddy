// Run inside the assigned Codex session, from its project directory.
import fs from 'node:fs';
import path from 'node:path';
import {root,loadConfig,credentials} from '../src/config.mjs';
import {Feishu} from '../src/feishu.mjs';
import {collectRelay} from '../src/session-relay.mjs';

async function main(){
 const [action,id,...rest]=process.argv.slice(2);
 const threadId=process.env.CODEX_THREAD_ID,cwd=process.cwd();
 if(!threadId)throw Error('请从目标 Codex 会话中操作');
 if(action==='identify'&&!id)return {threadId,directory:cwd};
 if(rest.length||!(action==='list'&&!id||['read','finish'].includes(action)&&/^[a-f0-9-]{36}$/.test(id||'')))
  throw Error('用法：identify、list、read 或 finish <完整任务 ID>');
 const readState=app=>JSON.parse(fs.readFileSync(path.join(root,'.private',app,'state.json'),'utf8'));
 const fetchSource=async(app,message)=>{
  const a=loadConfig().apps.find(x=>x.id===app&&x.enabled);
  if(!a)throw Error('应用未启用');
  const c=credentials(a);
  const api=new Feishu({root,scopeApp:app,appId:c.FEISHU_APP_ID,appSecret:c.FEISHU_APP_SECRET});
  const data=await api.request('/im/v1/messages/'+encodeURIComponent(message));
  return data.items?.find(m=>m.message_id===message);
 };
 const result=await collectRelay({root,loadConfig,readState,fetchSource,threadId,cwd,[action]:id});
 if(id&&!result.length)throw Error('任务未找到、已关闭或授权不符');
 return result;
}
main().then(result=>console.log(JSON.stringify(result))).catch(error=>{
 console.error(error.message);process.exitCode=1;
});
