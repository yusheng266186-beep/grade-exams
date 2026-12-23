'use strict';
// Only credentials deliberately entered into the local save dialog go into this file.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {storageError}=require('../orchestrator/diagnostic-logs.cjs');
const origin='https://www.istudyway.com.cn';
const loginPaths=['/zhihuiyun/login/index.html','/zhihuiyun/login/pc/login.html'];
function isAccountPage(url){
  try{
    const u=new URL(url);
    return u.origin===origin&&!u.username&&!u.password&&loginPaths.includes(u.pathname)&&
      !u.search&&['','#/'].includes(u.hash);
  }catch{return false;}
}
function valid(account,password){
  return typeof account==='string'&&account.trim().length>0&&account.length<=256&&
    typeof password==='string'&&password.length>0&&password.length<=512&&!/[\r\n\0]/.test(account+password);
}
function accountStore(dir,storage){
  const file=path.join(dir,'cloud-account.bin');
  let revision=0,cancel;
  const has=()=>fs.existsSync(file);
  const available=async()=>storage?.getSelectedStorageBackend?.()!=='basic_text'&&await storage?.isAsyncEncryptionAvailable();
  const unavailable='系统加密存储暂不可用。请解锁系统后重试，或直接在智慧教育云登录。';
  function write(cipher){
    if(!Buffer.isBuffer(cipher)||!cipher.length)throw Error(unavailable);
    const temp=file+'.'+randomUUID()+'.tmp';
    try{
      fs.writeFileSync(temp,cipher,{flag:'wx',mode:0o600,flush:true});
      fs.renameSync(temp,file);
    }finally{fs.rmSync(temp,{force:true});}
  }
  async function save(account,password){
    if(!valid(account,password))throw Error('请填写智慧教育云账号和密码。');
    if(cancel)throw Error('请等待本次保存完成。');
    const id=++revision;
    let timeout;
    try{
      const stopped=new Promise((_,reject)=>{
        cancel=()=>{revision++;reject(Error(unavailable));};
        timeout=setTimeout(cancel,60000);
      });
      const encrypted=async()=>{
        if(!await available()||id!==revision)throw Error('VAULT_UNAVAILABLE');
        return storage.encryptStringAsync(JSON.stringify({version:1,origin,account:account.trim(),password}));
      };
      const cipher=await Promise.race([encrypted(),stopped]);
      if(revision!==id)throw Error();
      write(cipher);
    }catch(e){throw storageError(unavailable,e);}
    finally{clearTimeout(timeout);cancel=null;}
  }
  async function load(){
    if(!has())return null;
    const id=revision;
    try{
      if(!await available())throw Error('VAULT_UNAVAILABLE');
      if(id!==revision)return null;
      const st=fs.lstatSync(file);
      if(!st.isFile()||!st.size||st.size>65536)throw Error();
      const {result,shouldReEncrypt}=await storage.decryptStringAsync(fs.readFileSync(file));
      if(id!==revision)return null;
      const value=JSON.parse(result);
      if(value.version!==1||value.origin!==origin||!valid(value.account,value.password))throw Error();
      if(shouldReEncrypt){
        const cipher=await storage.encryptStringAsync(result);
        if(id!==revision)return null;
        write(cipher);
      }
      return {account:value.account,password:value.password};
    }catch(e){
      if(id!==revision)return null;
      throw storageError('本机保存的账号无法解锁。请手动登录，或在账号与设置中重新保存。',e);
    }
  }
  function forget(){
    cancel?.();revision++;
    try{fs.rmSync(file,{force:true});}catch{throw Error('无法移除本机保存的账号，请检查系统文件权限。');}
  }
  return {has,save,load,forget,cancelSave:()=>cancel?.()};
}
module.exports={accountStore,isAccountPage};
