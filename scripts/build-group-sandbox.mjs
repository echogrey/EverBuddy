import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {spawnSync} from 'node:child_process';
import {root,loadConfig} from '../src/config.mjs';
import {ensureColima} from '../src/group-colima-runtime.mjs';

const args=process.argv.slice(2);if(args.length&&!(args.length===2&&args[0]==='--codex-binary'&&path.isAbsolute(args[1])))throw Error('用法：node scripts/build-group-sandbox.mjs [--codex-binary 绝对路径]');
const settings=loadConfig(),sandbox=settings.groupSandbox||{},env={...process.env,...(sandbox.dockerHost?{DOCKER_HOST:sandbox.dockerHost}:{})};
await ensureColima(sandbox.colimaProfile||'');
const run=(cmd,argv,options={})=>{const r=spawnSync(cmd,argv,{env,encoding:'utf8',...options});if(r.status!==0)throw Error(cmd+' 执行失败，请检查容器环境及依赖');return r.stdout?.trim()||''};
const arch=run('docker',['info','--format','{{.Architecture}}']);const platform=({aarch64:'arm64',arm64:'arm64',x86_64:'x64',amd64:'x64'})[arch];if(!platform)throw Error('尚不支持此容器架构：'+arch);
const stage=path.join(root,'artifacts','build','member-sandbox-'+crypto.randomUUID());fs.mkdirSync(stage,{recursive:true,mode:0o700});
try{
fs.writeFileSync(path.join(stage,'.dockerignore'),'*\n!Dockerfile\n!codex\n!codex-code-mode-host\n!bridge.py\n!proxy.py\n');
for(const file of ['Dockerfile','bridge.py','proxy.py'])fs.copyFileSync(path.join(root,'infra/member-sandbox',file),path.join(stage,file));
let binary=args[1],codeHost=binary?path.join(path.dirname(binary),'codex-code-mode-host'):null;
if(!binary){
 const version=JSON.parse(fs.readFileSync(path.join(root,'node_modules/@openai/codex/package.json'),'utf8')).version;
 const output=run('npm',['pack','--json',`@openai/codex@${version}-linux-${platform}`,'--pack-destination',stage]);const file=JSON.parse(output)?.[0]?.filename;
 if(typeof file!=='string'||path.basename(file)!==file)throw Error('无法验证 Codex 安装包');
 const triple=platform==='arm64'?'aarch64-unknown-linux-musl':'x86_64-unknown-linux-musl';const inside=`package/vendor/${triple}/bin/codex`;
 const hostInside=`package/vendor/${triple}/bin/codex-code-mode-host`;
 run('tar',['-xzf',path.join(stage,file),'-C',stage,inside,hostInside]);binary=path.join(stage,inside);codeHost=path.join(stage,hostInside);
}
if(!fs.statSync(binary).isFile())throw Error('Codex 程序不可用');fs.copyFileSync(binary,path.join(stage,'codex'));fs.chmodSync(path.join(stage,'codex'),0o755);
if(!codeHost||!fs.existsSync(codeHost)||!fs.statSync(codeHost).isFile())throw Error('缺少与 Codex 同版本的辅助程序');fs.copyFileSync(codeHost,path.join(stage,'codex-code-mode-host'));fs.chmodSync(path.join(stage,'codex-code-mode-host'),0o755);
run('docker',['build','-t',sandbox.image||'everbuddy-member:dev',stage],{stdio:'inherit'});console.log('群成员隔离镜像已构建。');

}finally{fs.rmSync(stage,{recursive:true,force:true})}
