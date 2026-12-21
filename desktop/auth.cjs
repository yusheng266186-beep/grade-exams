'use strict';
// Keep the provider's own authentication flow. Only a short-lived QR image is forwarded to the local window.
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {findBin}=require('../orchestrator/config.cjs');
const pty=require(path.join(process.env.JW_CLI_ROOT,'node_modules','@lydell','node-pty'));
const isDoubao=process.argv[2]==='doubao';
const imageMode=isDoubao&&process.argv[3]!=='terminal';
const scratch=imageMode?fs.mkdtempSync(path.join(os.tmpdir(),'grading-qr-')):null;
const exe=isDoubao?findBin('doubao'):process.execPath;
const args=isDoubao?['login',imageMode?'--qr=png':'--qr=small']:[findBin('codebuddy'),'--strict-mcp-config','--tools','','--setting-sources','user'];
const term=pty.spawn(exe,args,{name:'xterm-256color',cols:94,rows:32,cwd:scratch||process.cwd(),
  env:{...process.env,TERM:'xterm-256color',...(scratch?{TMPDIR:scratch,TEMP:scratch,TMP:scratch}:{})},useConpty:true});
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
term.onData(text=>{
  if(imageMode)refreshQr();
  else send(text);
});
term.onExit(({exitCode})=>{
  clearInterval(timer);
  if(scratch)try{fs.rmSync(scratch,{recursive:true,force:true,maxRetries:2});}catch{}
  process.exit(exitCode||0);
});
process.on('message',msg=>{if(msg.type==='key'&&!imageMode)term.write(msg.data);else if(msg.type==='stop')term.kill();});
process.on('disconnect',()=>term.kill());
