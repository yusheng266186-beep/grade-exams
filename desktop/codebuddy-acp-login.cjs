'use strict';
// Explicit sign-in only. Model discovery uses its own read-only ACP session.
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {cleanEnv}=require('../orchestrator/cli-context.cjs');
const {killProcessTree}=require('../orchestrator/cli-runner.cjs');
const {domesticLogin}=require('./codebuddy-login.cjs');

function startAcpLogin({nodeBin,runtimeDir,cwd,onAuthUrl}){
  const bin=path.join(runtimeDir,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy');
  const env={...cleanEnv(process.env),JW_CLI_ROOT:runtimeDir,DISABLE_AUTOUPDATER:'1',CODEBUDDY_DISABLE_AUTOUPDATE:'1'};
  const child=spawn(nodeBin,[bin,'--acp','--strict-mcp-config','--tools','','--setting-sources','user'],{
    cwd,env,windowsHide:true,detached:process.platform!=='win32'
  });
  let cancel;
  const result=new Promise((resolve,reject)=>{
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    let phase=1,done=false,failure;
    function finish(error){
      if(done)return;
      done=true;failure=error;
      lines.close();
      child.stdin.end();
      killProcessTree(child);
    }
    cancel=()=>finish('已取消登录。');
    function send(method,params){
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:phase,method,params})+'\n');
    }
    child.stderr.resume();
    child.once('error',()=>finish('无法启动 CodeBuddy。'));
    child.stdin.on('error',()=>finish('登录连接已断开。'));
    lines.on('error',()=>finish('登录连接已断开。'));
    child.once('close',()=>{
      if(!done)return reject(Error('登录进程提前结束。'));
      if(failure)reject(Error(failure));
      else resolve({ok:true});
    });
    lines.on('line',line=>{
      if(done)return;
      let msg;
      try{msg=JSON.parse(line);}catch{return;}
      if(msg?.method){
        if(phase!==2||msg.id!==undefined||msg.method!=='_codebuddy.ai/authUrl')return;
        const url=msg.params?.authUrl;
        if(typeof url!=='string'||!domesticLogin(url))return finish('登录地址无效。');
        try{
          Promise.resolve(onAuthUrl(url)).catch(()=>finish('无法打开登录地址。'));
        }catch{finish('无法打开登录地址。');}
        return;
      }
      if(msg?.id!==phase)return;
      if(msg.error||!Object.hasOwn(msg,'result')||msg.result?.ok===false)return finish('CodeBuddy 登录失败。');
      if(phase===1){
        phase=2;
        send('authenticate',{methodId:'internal'});
      }else finish();
    });
    send('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'grade-exams',version:require('./package.json').version}});
  });
  return {result,cancel};
}
module.exports={startAcpLogin};
