import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { root } from '../src/agent.mjs';
import {backgroundServicePath} from '../src/personal-runtime.mjs';
import {serviceLabel,legacyServiceLabels,matchesServiceDefinition,matchesLoadedService} from '../src/service-identity.mjs';

if(process.platform!=='darwin')throw new Error('此守护脚本仅支持 macOS；其他系统请使用 npm start 并自行配置进程管理。');
const label = serviceLabel;
const domain = `gui/${process.getuid()}`;
const plist = path.join(os.homedir(), 'Library/LaunchAgents', `${label}.plist`);
const action = process.argv[2] || 'status';
const run = args => spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
function ownDefinition(){
  const result=spawnSync('/usr/bin/plutil',['-convert','json','-o','-',plist],{encoding:'utf8'});let definition;try{if(result.status!==0)throw Error();definition=JSON.parse(result.stdout)}catch{throw new Error('已有 EverBuddy 服务配置不可读取；请先核实，不会更改。')}
  if(!matchesServiceDefinition(definition,{root,node:process.execPath}))throw new Error('已有 EverBuddy 服务指向其他安装或 Node；请先核实，不会更改。');
}
if (action === 'status') {
  const result = run(['print', `${domain}/${label}`]);
  if(result.status===0){
    try{ownDefinition();if(!matchesLoadedService(result.stdout,{root,node:process.execPath}))throw Error();console.log('服务配置和已加载程序指向当前安装；请核对实际进程。\n'+result.stdout.split('\n').filter(line => /state =|pid =|last exit code/.test(line)).join('\n'));}
    catch{console.log('同名 EverBuddy 服务已加载，但无法确认属于当前安装；请先核实实际进程与配置。');}
  }else console.log('EverBuddy 后台服务尚未加载。');
  if(result.status!==0&&fs.existsSync(path.join(root,'.private/service.lock')))console.log('服务锁仍存在；请核实是否有前台服务或异常退出遗留的锁。');
} else if (action === 'stop') {
  if(!fs.existsSync(plist))throw new Error('未找到当前安装的后台服务配置；请先核实实际服务，不会停止其他实例。');
  ownDefinition();
  const loaded=run(['print',`${domain}/${label}`]);if(loaded.status===0&&!matchesLoadedService(loaded.stdout,{root,node:process.execPath}))throw new Error('已加载的同名服务不属于当前安装或无法核实，不会停止。');
  const result = run(['bootout', domain, plist]);
  console.log(result.status === 0 ? 'EverBuddy 后台服务已停止。' : '服务未加载或停止失败。');
} else if (action === 'install') {
  for(const legacy of legacyServiceLabels){const legacyPlist=path.join(os.homedir(),'Library/LaunchAgents',`${legacy}.plist`);if(fs.existsSync(legacyPlist)||run(['print',`${domain}/${legacy}`]).status===0)throw new Error(`检测到旧后台服务或配置 ${legacy}。请先确认所属实例、停止旧服务并处理旧配置后再安装，避免重复消费；本命令不会更改旧服务。`);}
  const lock = path.join(root, '.private/service.lock');
  if (fs.existsSync(lock)) throw new Error('服务锁已存在。请先确认没有服务运行；若为异常退出的遗留锁，核实后手动清理。');
  if(run(['print',`${domain}/${label}`]).status===0)throw new Error('已有同名 EverBuddy 服务正在运行，请先核实其所属实例，不会覆盖或重复启动。');
  if(fs.existsSync(plist)){
    ownDefinition();
    const started=run(['bootstrap',domain,plist]);if(started.status!==0)throw new Error('已有服务配置未能启动，请检查服务状态：'+started.stderr);console.log('已使用现有 EverBuddy 后台服务配置启动。');process.exit(0);
  }
  const xml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const logs = path.join(root, 'logs');
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(path.join(root, 'src/main.mjs'))}</string></array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(backgroundServicePath(process.env.PATH,os.homedir(),process.execPath))}</string><key>HOME</key><string>${xml(os.homedir())}</string></dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${xml(path.join(logs, 'service.log'))}</string>
<key>StandardErrorPath</key><string>${xml(path.join(logs, 'error.log'))}</string>
</dict></plist>`, { mode: 0o600, flag:'wx' });
  const result = run(['bootstrap', domain, plist]);
  if (result.status !== 0) throw new Error(result.stderr);
  console.log('EverBuddy 后台服务已加载；登录 Mac 后自动启动。');
} else throw new Error('用法：node scripts/service.mjs install|status|stop');
