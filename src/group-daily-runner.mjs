import path from 'node:path';
import {CronExpressionParser} from 'cron-parser';
import {workspaceForContext} from './scoped-workspace.mjs';
import {syncGroupTranscript} from './group-transcript-sync.mjs';
import {summarizeGroupDaily,groupDailySchema} from './group-daily-summary.mjs';
import {appendRecord,readRecords,resolveWorkspacePath} from './group-transcript-collector.mjs';
import {curate,digestRecords} from '../scripts/group-daily-curator.mjs';

// A configured directory belongs to this group only. Unknown bot applications are
// skipped, as in the legacy collector; unknown human names stay anonymous.
export function resolveDailySender(sender,{policy,selfAppId='',selfName='机器人',known=[]}={}) {
 if(!sender?.id)return null;
 if(policy&&sender.sender_type!=='app'&&sender.sender_type!=='user')return {skip:true};
 if(policy&&sender.sender_type==='app'){
  if(sender.id===selfAppId)return {id:sender.id,name:selfName};
  return Object.hasOwn(policy.bots||{},sender.id)?policy.bots[sender.id]:{skip:true};
 }
 const entry=known.find(x=>x.id===sender.id);
 return {id:sender.id,name:(policy?.users&&Object.hasOwn(policy.users,sender.id)?policy.users[sender.id]:null)||entry?.name||(sender.sender_type==='app'?'机器人':'群成员')};
}

// History pages are read-only. Retry transient DNS/network or service errors;
// never retry arbitrary writes or continue after group authorization changes.
export async function readGroupHistoryWithRetry(read,{authorize=()=>{},wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 for(let attempt=0;attempt<3;attempt++){authorize();try{return await read()}catch(error){const code=error?.cause?.code||error?.code||'';const transient=['EAI_AGAIN','ENOTFOUND','ECONNRESET','ECONNREFUSED','ETIMEDOUT'].includes(code)||/\bHTTP=(429|502|503|504)\b/.test(String(error?.message||''));if(!transient||attempt===2)throw error;await wait(250*(2**attempt));}}
}

// Reads a bounded same-group history and writes only that group's isolated workspace.
export async function runGroupDaily(job,{root,api,generate,config,now=new Date(),resolveSender,authorize=()=>{}}={}){
 if(!job?.app||!/^oc_[A-Za-z0-9]+$/.test(job.chatId||'')||typeof generate!=='function')throw Error('群日报配置无效');
 authorize();const timeZone=job.timezone||'Asia/Shanghai';const midnight=CronExpressionParser.parse('0 0 * * *',{tz:timeZone,currentDate:new Date(now.getTime()+1)});const today=midnight.prev().toDate(),yesterday=midnight.prev().toDate();
 const workspace=workspaceForContext(root,{appId:job.app,chatId:job.chatId,chatType:'group',config}),workspaceRoot=path.dirname(workspace),slug=path.basename(workspace);
 const format=date=>new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
 const fetchPage=({type,id,page})=>{const q=new URLSearchParams({container_id_type:type,container_id:id,sort_type:'ByCreateTimeDesc',page_size:'50',...(type==='thread'?{start_time:String(Math.floor(yesterday.getTime()/1000)),end_time:String(Math.ceil(now.getTime()/1000))}:{}),...(page?{page_token:page}:{})});return readGroupHistoryWithRetry(()=>api.request('/im/v1/messages?'+q),{authorize})};
 const result=await syncGroupTranscript({chatId:job.chatId,fromMs:yesterday.getTime(),toMs:now.getTime(),fetchPage,strict:true,resolveSender:resolveSender||((s)=>s?.id?{id:s.id,name:s.sender_type==='app'?'机器人':'群成员'}:null),save:record=>{authorize();return appendRecord({workspace,record},{allowedRoot:workspaceRoot,timeZone,strictConflict:true})}});
 const days=[];for(const date of [format(yesterday),format(today)]){const options={slug,date,workspaceRoot,timeZone,requireCodex:true};authorize();const status=curate({...options,dryRun:true});if(status.status!=='dry-run'){days.push({date,status:status.status});continue;}const records=readRecords(resolveWorkspacePath(workspace,'memory','sessions',date+'.ndjson'),{strict:true});const summary=await summarizeGroupDaily(records,{generate:prompt=>generate(prompt,{date,responseSchema:groupDailySchema})});authorize();const saved=curate({...options,codexSummary:summary,expectedSourceDigest:digestRecords(records)});days.push({date,status:saved.status,records:saved.records});}
 return {records:result.records,threads:result.threads,days};
}

export function authorizeGroupDaily(job,{app,apps,config}){
 const current=apps.get(job.app);
 if(current!==app||!current?.store?.data?.groups?.includes(job.chatId)||!config.groupAccess?.some(g=>g.app===job.app&&g.chat===job.chatId))throw Error('本群日报授权已撤销');
 const live=config.schedules?.find(j=>j.id===job.id);
 if(!live?.enabled||live.app!==job.app||live.chatId!==job.chatId||live.type!==job.type||live.timezone!==job.timezone||live.cron!==job.cron)throw Error('群日报配置已变化');
}
