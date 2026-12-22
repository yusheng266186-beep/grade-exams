'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {EventEmitter}=require('node:events'),{Duplex,PassThrough}=require('node:stream');
const {profileStore}=require('../cloud-profiles.cjs');
const ws=require('../workspace.cjs'),{site,monitorSite}=require('./fixture.cjs');
const {serve}=require('../agent-bridge.cjs');
const partition='persist:jw-istudyway',noop=()=>{};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jw-12-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function fixture(t,home=temp(t)){
  const timers=[],panes=[],sessions=new Map(),events=[],ipcMain=new EventEmitter(),workers=[];
  const sessionsFor=key=>{
    if(!sessions.has(key))sessions.set(key,{
      setPermissionRequestHandler:noop,setPermissionCheckHandler:noop,webRequest:{onHeadersReceived:noop},
      setUserAgent:noop,getUserAgent:()=>'',on:noop,flushes:0,cookies:{flushes:0,async flushStore(){this.flushes++;}},
      flushStorageData(){this.flushes++;},async clearStorageData(){this.cleared=true;},async clearCache(){this.empty=true;}
    });
    return sessions.get(key);
  };
  class View{
    constructor({webPreferences}){
      const c=this.webContents=new EventEmitter();
      const frame={messages:[],send(...args){this.messages.push(args);}};
      Object.assign(c,{partition:webPreferences.partition,mainFrame:frame,url:'about:blank',pings:0,
        navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},setWindowOpenHandler:fn=>c.popup=fn,
        isLoadingMainFrame:()=>false,isCrashed:()=>false,isDestroyed:()=>!!c.closed,close:()=>{c.closed=true;c.emit('destroyed');},
        getURL:()=>c.url,setZoomFactor:noop,insertCSS:async()=>{},loadURL:async url=>{
          c.emit('did-start-navigation',{},url,false,true);frame.url=c.url=url;c.emit('dom-ready');
        },
        executeJavaScriptInIsolatedWorld:async(_,items)=>{if(items[0].code.includes('HEAD'))c.pings++;return false;},
        executeJavaScript:async code=>{
          if(code.includes('function visibleRows'))return 'empty';
          const [op,arg]=JSON.parse('['+code.slice(code.lastIndexOf(')(')+2,-1)+']');
          c.calls.push(op);return c.site.call(op,arg);
        },calls:[]});
      panes.push(c);
    }
    setVisible(v){this.visible=v;}
    getVisible(){return this.visible;}
    setBackgroundColor(){}
    setBounds(){}
  }
  ipcMain.handle=(k,fn)=>ipcMain[k]=fn;
  const electron={ipcMain,WebContentsView:View,session:{fromPartition:sessionsFor},app:{getPath:()=>home,requestSingleInstanceLock:()=>false,quit:noop},
    safeStorage:{isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async()=>Buffer.from('cipher')},
    powerSaveBlocker:{start:noop,isStarted:()=>false}};
  const wc=Object.assign(new EventEmitter(),{mainFrame:{},getZoomFactor:()=>1,focus:noop});
  const host={webContents:wc,on:noop,isDestroyed:()=>false,isMinimized:()=>false,show:noop,focus:noop,
    getContentSize:()=>[1024,768],contentView:{addChildView:noop,removeChildView:noop}};
  const vault=require('../cloud-account.cjs');
  const account={...vault,accountStore:(dir,storage)=>vault.accountStore(dir,storage,'darwin')};
  const file=require.resolve('../cloud.cjs'),local=require('node:module').createRequire(file),mod={};
  const interval=(fn,ms)=>{timers.push({fn,ms});return {unref(){return this;}};};
  vm.compileFunction(fs.readFileSync(file,'utf8'),['require','module','__dirname','setInterval'],{filename:file})(
    k=>k==='electron'?electron:k==='./cloud-account.cjs'?account:local(k),mod,path.dirname(file),interval);
  const cloud=mod.exports;
  const mock={electron,'./cloud.cjs':cloud,'node:fs':{...fs,existsSync:()=>true},
    'node:child_process':{fork(){
      const proc=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),connected:true,send:m=>proc.reply=m});
      workers.push(proc);return proc;
    }}};
  const source=fs.readFileSync(require.resolve('../main.cjs'),'utf8')+`
    root=home;accounts={view:()=>({serviceRoute:'internal'}),mask:x=>x,context:()=>null};
    return {call,businessBusy,matchLegacy,status:()=>({active:activeStatus()})};`;
  const api=vm.compileFunction(source,['require','__dirname','home'])(k=>mock[k]||local(k),path.dirname(file),home);
  cloud.register((type,data)=>events.push({type,data:structuredClone(data)}),noop,api.businessBusy,host,api.matchLegacy);
  t.after(()=>cloud.close());
  const layout=()=>{
    const {revision,profileId}=events.findLast(x=>x.type==='cloud').data;
    return ipcMain.portal({sender:wc,senderFrame:wc.mainFrame},'layout',{revision,profileId,x:0,y:0,width:500,height:600});
  };
  async function paper(s=site()){
    cloud.state().connected=true;
    cloud.open('tasks');await tick();
    const main=panes.at(-1);
    await cloud.readList();
    const c=main.popup({url:s.location.href}).createWindow({});
    c.site=s;await c.loadURL(s.location.href);
    return c;
  }
  return {...api,cloud,timers,panes,sessions,home,events,ipcMain,electron,layout,paper,workers};
}

test('WO-12 upgrade adopts legacy credentials and marker in place and validates the private index',async t=>{
  const home=temp(t),file=path.join(home,'cloud-account.bin'),flag=path.join(home,'cloud-session');
  fs.writeFileSync(file,'opaque legacy cipher');fs.writeFileSync(flag,'legacy');
  const {cloud,panes}=fixture(t,home);
  assert.ok(cloud.state().remembered);
  cloud.restore();
  assert.equal(panes[0].partition,partition);
  assert.equal(fs.readFileSync(file,'utf8'),'opaque legacy cipher');
  assert.equal(fs.readFileSync(flag,'utf8'),'legacy');
  const index=path.join(home,'cloud-profiles.json');
  if(process.platform!=='win32')assert.equal(fs.statSync(index).mode&0o777,0o600);
  const store=profileStore(home);
  for(const name of ['密码','13900001111','a@school','账号乔','password','张三：test'])assert.throws(()=>store.create(name));
  const p=store.create('语文');
  assert.equal(p.partition,partition+'-'+p.id);
  store.activate(p.id);store.rename(p.id,'高三语文');
  for(const teacherName of ['未署名','张三 13900001111','账号','谢-某'])store.remember(p.id,[{isMe:true,teacherName}]);
  assert.equal(store.get(p.id).lastTeacherName,'');
  store.remember(p.id,[{isMe:false,teacherName:'王小明'},{isMe:true,teacherName:'乔小明'}]);
  const reopened=profileStore(home);
  assert.equal(reopened.current(),p.id);assert.equal(reopened.get(p.id).lastTeacherName,'乔老师');
  assert.doesNotMatch(fs.readFileSync(index,'utf8'),/小明|13900001111|opaque/);
  const data=JSON.parse(fs.readFileSync(index));
  data.profiles[1].partition=partition;fs.writeFileSync(index,JSON.stringify(data));
  assert.throws(()=>profileStore(home),/索引/);
});

test('WO-12 shared scope and different bindings stay on their own paper, background HEAD only, all stores flush',async t=>{
  const {cloud,paper,timers,panes,sessions,call}=fixture(t);
  const a=await paper(),first=await call('capture',{});
  const {activeId:id}=await call('createCloudProfile',{name:'祝老师'});
  const s=site();s.owner.fkMarkingTeacherId='second';
  const b=await paper(s),second=await call('capture',{});
  assert.equal(second.scope,first.scope);assert.notEqual(second.binding,first.binding);
  assert.equal(first.cloudProfileId,'default');assert.equal(second.cloudProfileId,id);
  assert.equal(b.partition,partition+'-'+id);
  assert.ok(cloud.profiles().profiles.every(p=>p.online));
  await assert.rejects(call('history',{id:first.id}),/切回/);
  const beats=timers.filter(x=>x.ms===600000);
  assert.equal(beats.length,2);
  const prior=a.calls.length;
  for(const {fn} of beats)await fn();
  assert.equal(panes[0].pings,1);assert.equal(a.calls.length,prior);assert.equal(b.calls.at(-1),'locate');
  await call('switchCloudProfile',{profileId:'default'});
  assert.equal((await cloud.page('preview')).binding,first.binding);
  await tick();
  assert.ok(!a.closed&&!b.closed);
  for(const s of sessions.values())s.flushes=s.cookies.flushes=0;
  await cloud.flush();
  assert.equal(sessions.size,2);
  for(const s of sessions.values())assert.equal(s.flushes+s.cookies.flushes,2);
});

test('WO-12 legacy mapping leaves hashes untouched and only the verified peer is remembered',async t=>{
  const {cloud,home,paper,call,matchLegacy}=fixture(t);
  const s=monitorSite(),preview=await s.call('preview');
  const dir=ws.init(home,'istudyway',preview),original=ws.metaFor(dir);
  const {fingerprint}=require('../rubric-agent.cjs');
  await paper(s);
  matchLegacy('default',preview);
  const matched=ws.metaFor(dir);
  assert.equal(matched.cloudProfileId,'default');
  assert.equal(fingerprint(original),fingerprint(matched));
  assert.deepEqual(matched.job,original.job);
  await call('peerStats',{id:original.id});
  assert.equal(cloud.profiles().profiles[0].lastTeacherName,'林老师');
  assert.doesNotMatch(JSON.stringify(cloud.profiles()),/周老师|13900001111|private/);
});

test('WO-12 live worker cannot change profiles, submit as a new teacher, or reacquire a reloaded document',async t=>{
  const {cloud,call,paper,workers}=fixture(t);
  const {activeId:id}=await call('createCloudProfile',{name:'数学'});
  const c=await paper(),job=await call('capture',{});
  const start=()=>call('start',{mode:'verify',id:job.id});
  c.site.owner.fkMarkingTeacherId='other';
  await assert.rejects(start(),/切换/);
  assert.equal(workers.length,0);
  c.site.owner.fkMarkingTeacherId='teacher';
  await start();
  for(const op of ['switchCloudProfile','removeCloudProfile','clearCloud','createCloudProfile'])
    await assert.rejects(call(op,{profileId:'default'}),/进行中/);
  assert.equal(cloud.profiles().activeId,id);
  const lock=await cloud.lock(job);
  c.site.owner.fkMarkingTeacherId='another';
  await assert.rejects(lock.page('submit'),e=>e.notSent&&/切换/.test(e.message));
  c.site.owner.fkMarkingTeacherId='teacher';
  await c.loadURL(c.getURL());
  await assert.rejects(lock.page('correct'),e=>e.notSent&&/切换/.test(e.message));
  const w=workers[0];
  w.emit('message',{type:'page',data:{op:'history',arg:{},id:5}});
  await tick();
  assert.match(w.reply.value.error,/已切换/);
  assert.ok(!c.calls.some(op=>['submit','correct'].includes(op)));
  w.emit('message',{type:'result',data:{ok:true}});w.emit('close');
  await call('switchCloudProfile',{profileId:'default'});
});

test('WO-12 a login redirect in the task tab invalidates an already locked paper before reauthentication',async t=>{
  const {cloud,call,paper,panes}=fixture(t);
  const c=await paper(),job=await call('capture',{});
  const lock=await cloud.lock(job);
  panes[0].emit('did-redirect-navigation',{},'https://www.istudyway.com.cn/zhihuiyun/login/pc/login.html#/',false,true);
  assert.ok(c.closed);
  await assert.rejects(lock.page('submit'),e=>e.notSent&&/已切换/.test(e.message));
  assert.ok(!c.calls.includes('submit'));
});

test('WO-12 late paper and autofill callbacks cannot cross profiles, even after switching back',async t=>{
  const {cloud,paper,call,ipcMain,layout,panes,electron,home}=fixture(t);
  const c=await paper(),late=Promise.withResolvers();
  c.executeJavaScript=()=>late.promise;
  const pending=cloud.page('preview');
  await call('createCloudProfile',{name:'新教师'});
  late.resolve(await c.site.call('preview'));
  await assert.rejects(pending,/已切换/);
  await call('switchCloudProfile',{profileId:'default'});
  fs.writeFileSync(path.join(home,'cloud-account.bin'),'cipher');
  const vault=Promise.withResolvers();
  electron.safeStorage.decryptStringAsync=()=>vault.promise;
  cloud.open('login');await tick();layout();
  const login=panes[0],frame=login.mainFrame;
  assert.equal(frame.messages[0][0],'cloud:prepare');
  ipcMain.emit('cloud:ready',{sender:login,senderFrame:frame},frame.messages[0][1]);
  await tick();
  await call('createCloudProfile',{name:'另一位'});
  await call('switchCloudProfile',{profileId:'default'});
  vault.resolve({result:JSON.stringify({version:1,origin:'https://www.istudyway.com.cn',account:'private',password:'hidden'})});
  await tick();
  assert.equal(ipcMain.listenerCount('cloud:ready'),1);
  assert.ok(!frame.messages.some(([k])=>k==='cloud:fill'));
});

test('WO-12 clear and delete affect exactly one partition, including when default is removed',async t=>{
  const {cloud,call,paper,home,sessions}=fixture(t);
  await paper();
  fs.writeFileSync(path.join(home,'cloud-account.bin'),'legacy');
  const {activeId:id}=await call('createCloudProfile',{name:'数学'});
  await paper();
  const dir=path.join(home,'cloud-profiles',id);
  await call('saveCloudAccount',{profileId:id,account:'private',password:'secret',consent:true});
  assert.equal(fs.readFileSync(path.join(dir,'cloud-account.bin'),'utf8'),'cipher');
  await assert.rejects(call('removeCloudProfile',{profileId:id}),/当前/);
  await call('clearCloud',{profileId:id});
  assert.ok(!fs.existsSync(path.join(dir,'cloud-account.bin'))&&!fs.existsSync(path.join(dir,'cloud-session')));
  assert.ok(sessions.get(partition+'-'+id).cleared&&!sessions.get(partition).cleared);
  assert.equal(fs.readFileSync(path.join(home,'cloud-account.bin'),'utf8'),'legacy');
  assert.ok(fs.existsSync(path.join(home,'cloud-session')));
  await call('switchCloudProfile',{profileId:'default'});
  await call('removeCloudProfile',{profileId:id});
  assert.ok(!fs.existsSync(dir)&&cloud.state().connected);
  const next=await call('createCloudProfile',{name:'物理'});
  await call('removeCloudProfile',{profileId:'default'});
  assert.equal(profileStore(home).current(),next.activeId);
  assert.ok(!fs.existsSync(path.join(home,'cloud-account.bin')));
});

function createPair(){
  const c2s=new PassThrough(),s2c=new PassThrough();
  const wrap=(readable,writable)=>{
    const d=new Duplex({
      allowHalfOpen:true,
      autoDestroy:false,
      read(){readable.resume();},
      write(chunk,enc,cb){writable.write(chunk,enc,cb);},
      final(cb){writable.end(cb);},
      destroy(err,cb){readable.destroy();writable.destroy();cb(err);}
    });
    readable.on('data',chunk=>{if(!d.push(chunk))readable.pause();});
    readable.on('end',()=>d.push(null));
    readable.on('error',err=>d.destroy(err));
    return d;
  };
  return [wrap(s2c,c2s),wrap(c2s,s2c)];
}
test('WO-12 bridge returns only profile labels, rejects extra arguments, unknown IDs and a concurrent switch',async t=>{
  const api=fixture(t);
  const {activeId}=await api.call('createCloudProfile',{name:'数学'});
  async function request(op,args={}){
    const [client,socket]=createPair();
    const run=serve(socket,api);
    client.end(JSON.stringify({id:1,op:'call',body:{op,args}})+'\n');
    let text='';for await(const bytes of client)text+=bytes;
    await run;return JSON.parse(text);
  }
  const {value}=await request('cloudProfiles');
  assert.equal(value.activeId,activeId);
  assert.deepEqual(Object.keys(value.profiles[0]).sort(),['active','id','lastTeacherName','name','online']);
  for(const args of [{profileId:'unknown'},{profileId:'default',password:'secret'},{}])
    assert.ok((await request('switchCloudProfile',args)).error);
  assert.ok((await request('cloudProfiles',{all:true})).error);
  assert.ok((await request('removeCloudProfile',{profileId:'default'})).error);
  const hold=Promise.withResolvers();
  api.cloud.open('login');
  api.sessions.get(partition+'-'+activeId).clearStorageData=()=>hold.promise;
  const clearing=api.call('clearCloud',{profileId:activeId});
  assert.match((await request('switchCloudProfile',{profileId:'default'})).error,/进行中/);
  hold.resolve();await clearing;
  assert.equal((await request('switchCloudProfile',{profileId:'default'})).value.activeId,'default');
});

test('WO-12 stage includes all engine files and profile module, codesign uses one identity and propagates failure',t=>{
  const file=require.resolve('../build/pack.cjs'),source=fs.readFileSync(file,'utf8');
  assert.match(source,/function stage\(\)[\s\S]*?'engine','orchestrator'[\s\S]*?'cloud-profiles.cjs'/);
  const {signBundle}=require(file),bundle=temp(t);
  const frameworks=path.join(bundle,'Contents/Frameworks');
  fs.mkdirSync(frameworks,{recursive:true});
  for(const item of ['Helper.app','Electron.framework'])fs.mkdirSync(path.join(frameworks,item));
  const vendor=path.join(bundle,'Contents/Resources/runtime');
  fs.mkdirSync(vendor,{recursive:true});fs.writeFileSync(path.join(vendor,'cli'),'original');
  const env=process.env,original=env.JW_MAC_SIGN_IDENTITY;
  t.after(()=>{if(original===undefined)delete env.JW_MAC_SIGN_IDENTITY;else env.JW_MAC_SIGN_IDENTITY=original;});
  for(const identity of ['-','Stable ID']){
    if(identity==='-')delete env.JW_MAC_SIGN_IDENTITY;else env.JW_MAC_SIGN_IDENTITY=identity;
    const calls=[];
    signBundle(bundle,undefined,(exe,args)=>{assert.equal(exe,'codesign');calls.push(args);});
    assert.deepEqual(calls.map(a=>path.basename(a.at(-1))),['Electron.framework','Helper.app',path.basename(bundle),path.basename(bundle)]);
    for(const a of calls.slice(0,-1))assert.equal(a[a.indexOf('--sign')+1],identity);
    assert.deepEqual(calls.at(-1).slice(0,3),['--verify','--deep','--strict']);
  }
  let count=0;
  assert.throws(()=>signBundle(bundle,'missing',()=>{count++;throw Error('identity not found');}),/identity not found/);
  assert.equal(count,1);
  assert.equal(fs.readFileSync(path.join(vendor,'cli'),'utf8'),'original');
});
