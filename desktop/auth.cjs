'use strict';
// Keep the provider's own authentication flow. Only a short-lived QR image is forwarded to the local window.
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {findBin}=require('../orchestrator/config.cjs');
const pty=require(path.join(process.env.JW_CLI_ROOT,'node_modules','@lydell','node-pty'));
const isDoubao=process.argv[2]==='doubao';
const imageMode=isDoubao&&process.argv[3]!=='terminal';
const cb=!isDoubao;
const {loginScreens}=require('./codebuddy-login.cjs');
const scratch=imageMode?fs.mkdtempSync(path.join(os.tmpdir(),'grading-qr-')):null;
const exe=isDoubao?findBin('doubao'):process.execPath;
const args=isDoubao?['login',imageMode?'--qr=png':'--qr=small']:[findBin('codebuddy'),'--strict-mcp-config','--tools','','--setting-sources','user'];
const authDir=cb?path.join(process.cwd(),'codebuddy-login'):scratch;
if(cb)fs.mkdirSync(authDir,{recursive:true,mode:0o700});
const term=pty.spawn(exe,args,{name:'xterm-256color',cols:cb?256:94,rows:32,cwd:authDir||process.cwd(),
  env:{...require('../orchestrator/cli-context.cjs').cleanEnv(process.env),TERM:'xterm-256color',
    ...(cb?{BROWSER:process.platform==='win32'?path.join(path.dirname(process.execPath),'no-browser.disabled'):'/usr/bin/false'} : {}),...(scratch?{TMPDIR:scratch,TEMP:scratch,TMP:scratch}:{})},useConpty:true});
let last='',timer;
const send=data=>{if(process.connected)process.send(data);};
function refreshQr(){
  try{
    for(const file of fs.readdirSync(scratch,{recursive:true})){
      if(!/\.png$/i.test(file))continue;
      const full=path.join(scratch,file),stat=fs.lstatSync(full);
      if(!stat.isFile()||stat.size<80||stat.size>1500000||!fs.realpathSync(full).startsWith(fs.realpathSync(scratch)+path.sep))continue;
      const bytes=fs.readFileSync(full);
      if(bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.subarray(-8,-4).toString()!=='IEND')continue;
      const uri='data:image/png;base64,'+bytes.toString('base64');
      if(last!==uri){send({qr:uri});last=uri;}
    }
  }catch{}
}
if(scratch)timer=setInterval(refreshQr,550);
let outcome=1;
const consume=cb&&loginScreens({
  write:s=>term.write(s),request:url=>send({authorize:url}),
  switching:process.argv[3]==='switch',
  privateDirectory:()=>fs.lstatSync(authDir).isDirectory()&&fs.readdirSync(authDir).length===0,
  done:ok=>{outcome=ok?0:1;if(ok)setTimeout(()=>term.kill(),350);else term.kill();}
});
term.onData(text=>{
  if(cb)consume(text);
  else if(imageMode)refreshQr();
  else send(text);
});
term.onExit(({exitCode})=>{
  clearInterval(timer);
  if(scratch)try{fs.rmSync(scratch,{recursive:true,force:true,maxRetries:2});}catch{}
  process.exit(cb?outcome:exitCode||0);
});
process.on('message',msg=>{if(msg.type==='key'&&isDoubao&&!imageMode)term.write(msg.data);else if(msg.type==='stop')term.kill();});
process.on('disconnect',()=>term.kill());
