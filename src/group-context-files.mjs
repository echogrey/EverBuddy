import {contextPaths} from './group-baseline.mjs';
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {CronExpressionParser} from 'cron-parser';import {root} from './config.mjs';import {workspaceForContext} from './scoped-workspace.mjs';

// Explicitly configured files are background for exactly one app and group, not authorization.
export function readGroupContextFiles(config,appId,chatId,{appRoot=root,now=new Date()}={}){
 const group=config.groupAccess?.find(g=>g.app===appId&&g.chat===chatId);const paths=contextPaths(config,group);
 if(group?.dailyContextEnabled===true){const timeZone=config.schedules?.find(j=>j.app===appId&&j.chatId===chatId&&j.type==='group-daily')?.timezone||'Asia/Shanghai';const cursor=CronExpressionParser.parse('0 0 * * *',{tz:timeZone,currentDate:new Date(now.getTime()+1)});cursor.prev();const workspace=fs.realpathSync(workspaceForContext(appRoot,{appId,chatId,chatType:'group',config}));for(let i=0;i<3;i++){const day=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(cursor.prev().toDate());const file=path.join(workspace,'memory','daily',day+'.md');if(fs.existsSync(file)){if(fs.realpathSync(file)!==file)throw Error('群日报路径不能包含软链接');paths.push(file);}}}

 const files=[];let total=0;
 for(const file of paths){let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>65536)throw Error();const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(bytes.length!==stat.size||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs)throw Error();total+=bytes.length;if(total>102400)throw Error();files.push({name:path.basename(file),content:bytes.toString('utf8')})}catch{throw Error('群上下文文件不可读、为链接或超过大小限制，请检查本群配置')}finally{if(fd!==undefined)fs.closeSync(fd)}}
 return {files,version:crypto.createHash('sha256').update(JSON.stringify({paths,files})).digest('hex')};
}
