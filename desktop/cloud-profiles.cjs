'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const partition=id=>'persist:jw-istudyway'+(id==='default'?'':'-'+id);
const sensitive=/密码|口令|账号|帐号|工号|手机|电话|邮箱|未署名|password|passwd|account|login|token|secret|cookie|username/i;
function label(value){
  const name=typeof value==='string'?value.trim():'';
  if(!/^[\p{Script=Han}a-zA-Z]{1,16}$/u.test(name)||sensitive.test(name))
    throw Error('备注请用 1 至 16 个汉字或字母，勿填写账号、电话或密码。');
  return name;
}
function maskedTeacher(teachers){
  const me=teachers.filter(t=>t.isMe===true);
  if(me.length!==1)return '';
  const name=me[0].teacherName;
  if(typeof name!=='string'||!/^([\p{Script=Han}]{1,12}|[a-zA-Z]{1,24})(老师)?$/u.test(name)||sensitive.test(name))return '';
  return Array.from(name)[0]+'老师';
}
function profileStore(home){
  const file=path.join(home,'cloud-profiles.json');
  const make=(id,name)=>({id,name:label(name),partition:partition(id),createdAt:Date.now(),lastTeacherName:''});
  let index;
  function commit(profiles,activeId=index.activeId){
    const next={activeId,profiles};
    const temp=file+'.'+randomUUID();
    try{
      fs.writeFileSync(temp,JSON.stringify(next),{mode:0o600,flag:'wx',flush:true});
      fs.renameSync(temp,file);
      index=next;
    }finally{fs.rmSync(temp,{force:true});}
  }
  function get(id){
    const p=index.profiles.find(p=>p.id===id);
    if(!p)throw Error('找不到该教师档案。');
    return p;
  }
  if(!fs.existsSync(file))commit([make('default','默认教师')],'default');
  else{
    const {profiles,activeId}=JSON.parse(fs.readFileSync(file,'utf8'));
    const seen=new Set();
    index={activeId,profiles:profiles.map(({id,name,partition:key,createdAt,lastTeacherName})=>{
      if(typeof id!=='string'||id!=='default'&&!uuid.test(id)||seen.has(id)||key!==partition(id)||
        !Number.isSafeInteger(createdAt)||typeof lastTeacherName!=='string'||lastTeacherName&&!/^[\p{Script=Han}a-zA-Z]老师$/u.test(lastTeacherName))
        throw Error('教师档案索引无效，请检查本机数据。');
      seen.add(id);
      return {id,name:label(name),partition:key,createdAt,lastTeacherName};
    })};
    get(activeId);
    fs.chmodSync(file,0o600);
  }
  function directory(id){
    get(id);
    return id==='default'?home:path.join(home,'cloud-profiles',id);
  }
  function create(name){
    const p=make(randomUUID(),name);
    commit([...index.profiles,p]);
    return p;
  }
  function change(id,patch){
    const entry=get(id);
    commit(index.profiles.map(p=>p===entry?{...p,...patch}:p));
  }
  function activate(id){
    get(id);
    commit(index.profiles,id);
  }
  function remove(id){
    if(id===index.activeId)throw Error('不能移除当前教师档案。');
    const dir=directory(id);
    if(id!=='default')fs.rmSync(dir,{recursive:true,force:true});
    commit(index.profiles.filter(p=>p.id!==id));
  }
  function remember(id,teachers){
    const lastTeacherName=maskedTeacher(teachers);
    if(lastTeacherName&&get(id).lastTeacherName!==lastTeacherName)change(id,{lastTeacherName});
  }
  function list(online){
    const {profiles,activeId}=index;
    return {activeId,profiles:profiles.map(({id,name,lastTeacherName})=>({
      id,name,lastTeacherName,active:id===activeId,online:!!online(id)
    }))};
  }
  return {get,directory,create,activate,remove,remember,rename:(id,name)=>change(id,{name:label(name)}),
    current:()=>index.activeId,all:()=>index.profiles,list};
}
module.exports={profileStore};
