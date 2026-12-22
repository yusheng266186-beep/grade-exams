'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),net=require('node:net'),path=require('node:path'),os=require('node:os');
const {EventEmitter,once}=require('node:events');
const {Duplex,PassThrough}=require('node:stream');
const {randomUUID}=require('node:crypto');
const {start,serve,endpoint}=require('../agent-bridge.cjs');
const {pageInfo,readPage}=require('../cloud-navigation.cjs');
const win=process.platform==='win32';
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jw-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const name=win?'\\\\.\\pipe\\grade-'+randomUUID():path.join(root,'a.sock');
  return {root,name,argv:['--agent-bridge='+name]};
}
const api={
  version:'3.2.9',
  status:()=>({active:{id:'job',mode:'full',logs:['进度 24/54','Cookie: private-value'],question:null,activity:null},lastFinished:null}),
  cloud:{
    state:()=>({connected:true,account:'private-value',password:'private-value',cookies:['private-value']}),
    agentPages:()=>[{id:1,key:'tasks',url:'https://www.istudyway.com.cn/',active:true,loading:false,error:false,ready:true}],
    inspect:async()=>({title:'阅卷任务'}),
    navigate:async body=>body.action==='tasks',
  },
  call:async(op,args)=>({op,args})
};
const request=(id,op,body)=>JSON.stringify({id,op,body})+'\n';
async function exchange(client,data){
  const bytes=Buffer.from(data);
  const split=bytes.indexOf('数')+1;
  if(split)client.write(bytes.subarray(0,split));
  client.end(bytes.subarray(split));
  let output='';
  client.setEncoding('utf8');
  for await(const part of client)output+=part;
  return output.trim().split('\n').map(line=>JSON.parse(line));
}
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
async function roundtrip(data,handlers=api){
  const [client,socket]=createPair();
  const [out]=await Promise.all([exchange(client,data),serve(socket,handlers)]);
  return out;
}
test('The bridge has no default endpoint and never replaces a file or a symlink',async t=>{
  const {name,argv}=fixture(t);
  assert.equal(await start(api,['--agent-bridge',name]),null);
  assert.equal(await start(api,['--debug=1']),null);
  assert.equal(endpoint(argv),name);
  for(const bad of ['', '1234','http://localhost','host:8111','\\\\remote\\pipe\\grade','/tmp/a\0b'])
    assert.throws(()=>endpoint(['--agent-bridge='+bad]));
  assert.throws(()=>endpoint(argv.concat(argv)));
  if(win)return;
  fs.writeFileSync(name,'untouched');
  await assert.rejects(start(api,argv),/占用/);
  fs.symlinkSync(name,name+'.link');
  await assert.rejects(start(api,[argv[0]+'.link']),/占用/);
  assert.equal(fs.readFileSync(name,'utf8'),'untouched');
  assert.ok(fs.lstatSync(name+'.link').isSymbolicLink());
});
test('NDJSON handles fragmented UTF-8, multiple requests, malformed JSON, status, and void responses',async()=>{
  const replies=await roundtrip(request('1','call',{op:'get',args:{id:'数学'}})+'{private-value\n'+
    request('2','status')+request('3','cloudInspect')+request('4','cloudNavigate',{action:'tasks'})+
    request(5,'call',{op:'stop'})+request(6,'call',{op:'list'}),{...api,call:async(op,args)=>{
      if(op==='list')throw Error('cloud-account.bin private-value');
      if(op!=='stop')return args;
    }});
  assert.deepEqual(replies[0],{id:'1',value:{id:'数学'}});
  assert.ok(replies[1].error);
  const status=replies[2].value;
  assert.equal(status.version,api.version);
  assert.equal(status.pages[0].key,'tasks');
  assert.equal(status.active.logs[0],'进度 24/54');
  assert.equal(status.lastFinished,null);
  assert.deepEqual(status.online,{connected:true});
  assert.deepEqual(replies.slice(3,6),[{id:'3',value:{title:'阅卷任务'}},{id:'4',value:true},{id:5,value:null}]);
  assert.ok(replies[6].error);
  assert.doesNotMatch(JSON.stringify(replies),/private-value|cloud-account|cookie/i);
});
test('Only the explicit desktop business methods reach call()',async()=>{
  const allowed='init list get create save review start stop capture history image fetchImage cloudList pickTask openCloud online answer assist cancelAssist'.split(' ');
  const denied='auth authKey authClose saveCloudAccount forgetCloudAccount clearCloud cancelCloudSave folder export trash drop parseReference submit correct executeJavaScript cookies safeStorage __proto__ constructor'.split(' ');
  const sent=[];
  const replies=await roundtrip([...allowed,...denied].map(op=>request(op,'call',{op})).join('')+
    request('other','submit')+request('bad','call',{op:'get',args:[]}),{...api,call:async op=>sent.push(op)});
  assert.deepEqual(sent,allowed);
  assert.ok(replies.slice(allowed.length).every(x=>x.error));
});
test('A bridge start broadcasts the job and mode before worker activity, including on renderer reload',async t=>{
  const {root}=fixture(t);
  const events=[],noop=()=>{};
  const worker=new EventEmitter();
  const {PassThrough}=require('node:stream');
  worker.stdout=new PassThrough();worker.stderr=new PassThrough();
  const activity={stage:'抽查 · 第 1 批',detail:'已抽查 0 / 8 份',percent:90,deadline:null};
  worker.send=()=>worker.emit('message',{type:'activity',data:activity});
  class Window extends EventEmitter{
    webContents=Object.assign(new EventEmitter(),{session:{setPermissionRequestHandler:noop},
      setWindowOpenHandler:noop,send:(channel,event)=>events.push({channel,...event})});
    isDestroyed(){return false;}
    isFullScreen(){return false;}
    loadFile(){}
  }
  let handlers,ready;
  const app=Object.assign(new EventEmitter(),{getPath:()=>root,setAppUserModelId:noop,
    requestSingleInstanceLock:()=>true,whenReady:()=>({then:fn=>{ready=fn();}})});
  const mocks={
    electron:{app,BrowserWindow:Window,ipcMain:{handle:noop},Menu:{setApplicationMenu:noop,buildFromTemplate:noop},
      powerSaveBlocker:{start:noop,isStarted:()=>false}},
    './cloud.cjs':{register:noop},
    './agent-bridge.cjs':{start:api=>{handlers=api;}},
    'node:child_process':{fork:()=>worker},
    'node:fs':{...fs,existsSync:()=>true}
  };
  mocks['./controller.cjs']=require('./fixture.cjs').controllerModule(mocks);
  const file=require.resolve('../main.cjs'),local=require('node:module').createRequire(file);
  require('node:vm').compileFunction(fs.readFileSync(file,'utf8'),['require','__dirname'],{filename:file})(
    name=>mocks[name]||local(name),path.dirname(file));
  await ready;
  const {id,job,settings}=await handlers.call('create',{kind:'demo'});
  const mode='full',review=await handlers.call('review',{id,mode,job,settings});
  const startTask=ok=>roundtrip(request(1,'call',{op:'start',args:{id,mode,review,ok}}),handlers);
  assert.ok((await startTask(false))[0].error);
  assert.deepEqual(events,[]);
  assert.deepEqual(await startTask(true),[{id:1,value:null}]);
  assert.deepEqual(events,[{channel:'desk-event',type:'started',data:{id,mode}},
    {channel:'desk-event',type:'activity',data:activity}]);
  assert.deepEqual((await handlers.call('init',{})).active,{id,mode,activity,logs:[],question:null});
  worker.emit('message',{type:'result',data:{ok:true}});
  worker.emit('close');
  assert.equal(events.at(-1).type,'finished');
  assert.equal(handlers.status().active,null);
});
test('Local socket binds privately and cleans up, or fails closed when the sandbox denies listening',async t=>{
  const {name,argv}=fixture(t);
  let bridge;
  try{bridge=await start(api,argv);}
  catch(e){
    if(e.code!=='EPERM'||process.env.CODEX_SANDBOX!=='seatbelt')throw e;
    assert.ok(!fs.existsSync(name));
    t.diagnostic('macOS sandbox denied listen (EPERM). Verified fail-closed startup. Private bind and teardown also exercised with a simulated listener.');
    return;
  }
  t.after(()=>bridge.close());
  if(!win){
    assert.equal(fs.statSync(name).mode&0o777,0o600);
    await assert.rejects(start(api,argv),/已经在运行/);
  }
  const [response]=await exchange(net.createConnection({path:name}),request('1','call',{op:'list'}));
  assert.deepEqual(response,{id:'1',value:{op:'list',args:{}}});
  const held=net.createConnection({path:name});
  await once(held,'connect');
  const end=once(held,'close');
  bridge.close();bridge.close();
  await end;
  if(!win)assert.equal(fs.existsSync(name),false);
});
if(!win)test('A stale socket is replaced under restrictive umask, chmod is enforced and close is idempotent',async t=>{
  const {name,argv}=fixture(t);
  // Simulate only bind/probe and the socket file type. chmod and unlink use a real temporary file.
  const stat=fs.lstatSync;
  t.mock.method(fs,'lstatSync',(file,...args)=>{
    const s=stat(file,...args);
    if(file===name&&s)s.isSocket=()=>true;
    return s;
  });
  fs.writeFileSync(name,'stale');
  t.mock.method(net,'createConnection',({path})=>{
    assert.equal(path,name);
    const probe=new EventEmitter();
    probe.setTimeout=probe.destroy=()=>{};
    process.nextTick(()=>probe.emit('error',Object.assign(Error(),{code:'ECONNREFUSED'})));
    return probe;
  });
  const server=new EventEmitter();
  const mask=process.umask();
  server.listen=options=>{
    assert.deepEqual(options,{path:name});
    assert.equal(process.umask(),0o077);
    fs.writeFileSync(name,'new',{flag:'wx',mode:0o777});
    process.nextTick(()=>server.emit('listening'));
  };
  server.close=t.mock.fn();
  t.mock.method(net,'createServer',()=>server);
  const bridge=await start(api,argv);
  assert.equal(process.umask(),mask);
  assert.equal(fs.statSync(name).mode&0o777,0o600);
  assert.equal(fs.readFileSync(name,'utf8'),'new');
  bridge.close();bridge.close();
  assert.equal(server.close.mock.callCount(),1);
  assert.ok(!fs.existsSync(name));
});

const center='https://www.istudyway.com.cn/zhihuiyun/dajingOnlineReading/index.html';
const tasks=center+'#/markingTask';
function documentFixture(url=tasks){
  const location=new URL(url),body={},nodes=[],clicked=[];
  const test={url,location,clicked,reads:0,getURL:()=>test.url,isDestroyed:()=>false,isLoadingMainFrame:()=>false};
  const document={title:'考试列表',body,baseURI:url,querySelectorAll:selector=>selector.includes('input[type=password]')?test.loginFields||[]:[],
    createTreeWalker:()=>{let i=0;return {nextNode:()=>nodes[i++]};}};
  test.document=document;
  test.executeJavaScriptInIsolatedWorld=async(world,[{code}])=>{
    test.reads++;
    assert.equal(world,1001);
    return require('node:vm').runInNewContext(code,{location,URL,document,NodeFilter:{SHOW_TEXT:4},getComputedStyle:()=>({})});
  };
  test.add=(name,innerText,attrs={})=>{
    const card={parentElement:body,closest:selector=>selector.startsWith('tr,')||selector.includes('[class*="login" i]')?card:null,
      checkVisibility:()=>true,getClientRects:()=>[{}]};
    const button={...card,parentElement:card,innerText,closest:s=>s.startsWith('button,')?button:card.closest(s),
      getAttribute:k=>attrs[k],hasAttribute:k=>Object.hasOwn(attrs,k),click:()=>clicked.push(name)};
    nodes.push({parentElement:card,nodeValue:name},{parentElement:button,nodeValue:innerText});
  };
  return test;
}
test('Inspection strips URL parameters, refuses login, wrong domains and a document replaced mid-request',async()=>{
  for(const url of ['about:blank',tasks.replace('https:','http:'),tasks.replace('.cn/','.cn.example/'),tasks.replace('www.','name:password@www.'),
    'https://www.istudyway.com.cn/zhihuiyun/login/pc/login.html#/',center+'#/login',center+'#/%6cogin']){
    const c=documentFixture(url);
    await assert.rejects(readPage(c));
    assert.equal(c.reads,0);
  }
  const c=documentFixture(center+'?ticket=private#/markingTask?sid=private');
  assert.equal(pageInfo(c.url).url,tasks);
  c.loginFields=[{getClientRects:()=>[{}],checkVisibility:()=>true}];
  await assert.rejects(readPage(c),/登录/);
  c.loginFields=[];
  c.location.href=center+'#/login';
  await assert.rejects(readPage(c),/页面已切换/);
});
test('WO-11 public login wrappers do not hide task cards, loading and expired pages stay distinct',async()=>{
  const c=documentFixture();
  c.document.querySelectorAll=selector=>selector.includes('#login')||selector.includes('.login_box')
    ?[{getClientRects:()=>[{}],checkVisibility:()=>true}]:[];
  c.add('数学期末','进入阅卷');
  assert.equal((await readPage(c)).buttons.length,1);
  c.document.body.innerText='登录已过期';
  await assert.rejects(readPage(c),/登录/);
  c.document.body=null;
  await assert.rejects(readPage(c),/加载中/);
});
test('WO-14 bridge restricts refreshModels to the optional engine only',async()=>{
  const args=[{},{engine:'doubao'},{engine:'codebuddy'},{engine:'auto'},{engine:null},{engine:'doubao',cli:{}},{profileId:'qr'}];
  const out=await roundtrip(args.map((args,i)=>request(i,'call',{op:'refreshModels',args})).join(''),api);
  assert.deepEqual(out.slice(0,3).map(x=>x.value.args),args.slice(0,3));
  assert.ok(out.slice(3).every(x=>x.error));
});
test('WO-11 bridge permits only status and a saved profile switch',async()=>{
  const seen=[];
  const out=await roundtrip([
    ['codebuddyStatus',{}],['switchCodebuddy',{profileId:'qr'}],['switchCodebuddy',{profileId:'qr',action:'delete'}],
    ['switchCodebuddy',{profileId:'qr',apiKey:'unsafe'}],['accountChange',{}],['authKey',{}]
  ].map(([op,args],i)=>request(i,'call',{op,args})).join(''),{...api,call:(op,args)=>{seen.push([op,args]);}});
  assert.deepEqual(seen,[['codebuddyStatus',{}],['switchCodebuddy',{profileId:'qr'}]]);
  assert.ok(out.slice(2).every(x=>x.error));
});
test('Hidden change-password fields allow inspection and navigation, but any visible login field blocks both',async()=>{
  const c=documentFixture();
  c.loginFields=[{getClientRects:()=>[]},{getClientRects:()=>[{}],checkVisibility:options=>!(options.checkOpacity&&options.checkVisibilityCSS)}];
  c.add('高三数学','开始阅卷',{href:'#/taskDetail'});
  const click={match:'开始阅卷',contextMatch:'数学'};
  assert.equal((await readPage(c)).buttons.length,1);
  await readPage(c,click);
  c.loginFields.push({getClientRects:()=>[{}],checkVisibility:()=>true});
  await assert.rejects(readPage(c),/登录/);
  await assert.rejects(readPage(c,click),/登录/);
  assert.deepEqual(c.clicked,['高三数学']);
});
test('Only known task and block routes allow the exact 评阅阅卷 entry',async()=>{
  const click={match:'评阅阅卷',contextMatch:'18'};
  for(const route of ['', '#/', '#/markingTask', '#/chooseBlock', '#/taskDetail?block=18']){
    const c=documentFixture(center+route);
    assert.ok(pageInfo(c.url).navigation);
    c.add('第18题','评阅阅卷',{href:'../readoverhomework/index.html#/'});
    c.add('第18题','评阅阅卷并提交');
    c.add('第18题','评阅阅卷',{'aria-label':'提交'});
    assert.equal((await readPage(c)).buttons.length,1);
    assert.equal((await readPage(c,click)).text,'评阅阅卷');
    assert.deepEqual(c.clicked,['第18题']);
  }
  for(const route of ['#/taskDetail/login','#/password','#/other','#/chooseBlockExtra']){
    const c=documentFixture(center+route);
    assert.equal(pageInfo(c.url).navigation,false);
    await assert.rejects(readPage(c,click));
    assert.equal(c.reads,0);
  }
});
test('Task and block clicks need one safe visible entry, with no arbitrary selectors, score actions or cross-domain links',async()=>{
  for(const url of [tasks,center+'#/chooseBlock']){
    const c=documentFixture(url);
    c.add('物理','普通阅卷');
    c.add('高三数学 第17题','普通阅卷');
    for(const label of ['提交','打分','保存成绩','确认改分','阅卷并提交','提交阅卷'])c.add('危险入口',label);
    c.add('伪装','阅卷',{'aria-label':'确认改分'});
    c.add('站外','进入',{href:'https://invalid.example/'});
    c.add('脚本','任务',{href:'javascript:bad()'});
    const view=await readPage(c);
    assert.equal(view.title,'考试列表');
    assert.equal(view.buttons.length,2);
    assert.match(view.buttons[1].context,/数学/);
    assert.equal(view.buttons[1].index,1);
    await assert.rejects(readPage(c,{match:'阅卷',contextMatch:''}),/多个/);
    for(const match of ['提交','打分','确认改分','保存成绩','.*','阅卷并提交','进入','任务'])
      await assert.rejects(readPage(c,{match,contextMatch:''}),/安全/);
    assert.deepEqual(c.clicked,[]);
    const result=await readPage(c,{match:'普通阅卷',contextMatch:'第17题'});
    assert.equal(result.index,1);
    assert.deepEqual(c.clicked,['高三数学 第17题']);
  }
  const paper=documentFixture('https://www.istudyway.com.cn/zhihuiyun/readoverhomework/index.html#/');
  await assert.rejects(readPage(paper,{match:'阅卷',contextMatch:''}),/列表/);
  assert.equal(paper.reads,0);
});

function cloudFixture(t){
  const {root}=fixture(t);
  const noop=()=>{}, events=[];
  class Pane{
    constructor(){
      this.setVisible=this.setBackgroundColor=noop;
      const c=this.webContents=new EventEmitter();
      Object.assign(c,{url:'about:blank',navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},
        getURL:()=>c.url,isCrashed:()=>false,isDestroyed:()=>false,isLoadingMainFrame:()=>false,
        setWindowOpenHandler:handler=>c.popup=handler,insertCSS:async()=>{},reload:()=>events.push('reload'),
        loadURL:async url=>{c.url=url;c.emit('dom-ready');},close:()=>events.push('closed')});
    }
  }
  const ses={setPermissionRequestHandler:noop,setPermissionCheckHandler:noop,webRequest:{onHeadersReceived:noop},
    setUserAgent:noop,getUserAgent:()=>'',on:noop};
  const electron={WebContentsView:Pane,app:{getPath:()=>root},ipcMain:{on:noop,handle:noop},session:{fromPartition:()=>ses}};
  const file=require.resolve('../cloud.cjs'),local=require('node:module').createRequire(file),moduleStub={};
  let refresh;
  require('node:vm').compileFunction(fs.readFileSync(file,'utf8'),['require','module','__dirname','setInterval'],{filename:file})(
    k=>k==='electron'?electron:local(k),moduleStub,path.dirname(file),fn=>{refresh=fn;return {unref:noop};});
  const cloud=moduleStub.exports;
  const state={busy:false};
  const tabs=[];
  cloud.register(noop,noop,()=>state.busy,{webContents:new EventEmitter(),on:noop,isMinimized:()=>false,
    isDestroyed:()=>false,show:noop,focus:noop,contentView:{addChildView:v=>tabs.push(v.webContents),removeChildView:noop}});
  cloud.state().connected=true;
  return {cloud,tabs,events,state,refresh:()=>refresh()};
}
test('Cloud navigation reuses the main task pane, respects busy state and closes only extra platform panes',async t=>{
  const {cloud,tabs,events,state}=cloudFixture(t);
  await cloud.navigate({action:'tasks'});
  const [main]=tabs;
  assert.equal(main.getURL(),tasks);
  await cloud.navigate({action:'tasks'});
  assert.deepEqual(events,['reload']);
  const url=center+'#/chooseBlock?token=private';
  const other=main.popup({url}).createWindow({});
  await other.loadURL(url);
  const [a,b]=cloud.agentPages();
  assert.equal(a.active,false);
  assert.equal(b.active,true);
  assert.ok(b.ready&&!b.url.includes('private'));
  other.url=tasks;
  other.executeJavaScript=async()=>[['当前标签','数学','2026','阅卷中']];
  other.executeJavaScriptInIsolatedWorld=async()=>({title:'当前标签',lines:[],buttons:[]});
  assert.equal((await cloud.readList())[0][0],(await cloud.inspect()).title);
  other.url=url;
  state.busy=true;
  await assert.rejects(cloud.navigate({action:'closeExtraPanes'}),/等待/);
  state.busy=false;
  await cloud.navigate({action:'selectPane',id:a.id});
  assert.ok(cloud.agentPages()[0].active);
  other.url='https://www.istudyway.com.cn.evil.example/';
  await assert.rejects(cloud.navigate({action:'selectPane',id:b.id}));
  await assert.rejects(cloud.navigate({action:'closeExtraPanes'}));
  other.url=url;
  await assert.rejects(cloud.navigate({action:'submit'}));
  assert.equal(await cloud.navigate({action:'closeExtraPanes'}),1);
  assert.deepEqual(events,['reload','closed']);
  assert.deepEqual(cloud.agentPages().map(x=>x.id),[a.id]);
});

test('Paper load and refresh dismiss only the visible fullscreen prompt before probing the SPA',async t=>{
  const {cloud,tabs,refresh,state}=cloudFixture(t);
  await cloud.navigate({action:'tasks'});
  const [c]=tabs,events=[],boxes=[];
  const paper='https://www.istudyway.com.cn/zhihuiyun/readoverhomework/index.html#/';
  const prompt='温馨提示：是否进入网页全屏模式？';
  function add(name,message,{hidden=false,disabled=false,submit=false}={}){
    const box={getClientRects:()=>[{}],checkVisibility:()=>!hidden,closest:()=>null,querySelector:()=>null};
    const buttons=['取 消','确定'].map((innerText,i)=>({
      ...box,innerText,click:()=>events.push(name+innerText),
      closest:s=>!i&&(disabled&&s.includes(':disabled')||submit&&s.includes('[type=submit]'))?box:null
    }));
    box.querySelectorAll=()=>buttons;
    box.nodes=[{parentElement:box,nodeValue:message},...buttons.map(b=>({parentElement:b,nodeValue:b.innerText}))];
    boxes.push(box);
  }
  const document={querySelectorAll:s=>s.includes('[role=dialog]')?boxes:[],
    createTreeWalker:box=>{let i=0;return {nextNode:()=>box.nodes[i++]};}};
  let current=paper,checks=0;
  c.executeJavaScriptInIsolatedWorld=async(world,[{code}])=>{
    checks++;
    assert.equal(world,1001);
    return require('node:vm').runInNewContext(code,{location:{href:current},document,NodeFilter:{SHOW_TEXT:4},getComputedStyle:()=>({})});
  };
  c.executeJavaScript=async code=>{
    if(code.includes('onPaper'))events.push('locate');
    return {ready:false};
  };
  await refresh();
  assert.equal(checks,0);
  add('提交','温馨提示：是否提交成绩？');
  add('无标题','是否进入网页全屏模式？');
  add('混合',prompt+'是否提交成绩？');
  add('隐藏',prompt,{hidden:true});
  add('禁用',prompt,{disabled:true});
  add('表单',prompt,{submit:true});
  c.url=paper;
  c.emit('did-finish-load');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(checks,1);
  assert.deepEqual(events,['locate']);
  add('全屏',prompt);
  state.busy=true;
  await refresh();
  assert.equal(checks,1);
  state.busy=false;
  current=tasks;
  await refresh();
  assert.deepEqual(events,['locate','locate']);
  current=paper;
  await refresh();
  await refresh();
  assert.deepEqual(events,['locate','locate','全屏取 消','locate','locate']);
  c.emit('did-start-navigation',{},paper,false,true);
  c.emit('did-finish-load');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events.slice(-2),['全屏取 消','locate']);
});

test('WO-08 bridge filters API keys from values and exceptions and rejects key management',async()=>{
  const secret='ck_private_value';
  const handlers={...api,call:async op=>{
    if(op==='list')throw Error('CODEBUDDY_AUTH_TOKEN=private');
    return {nested:[{apiKey:'private',CODEBUDDY_API_KEY:'private',CODEBUDDY_AUTH_TOKEN:'private',name:'主号'}],
      logs:[secret,'apiKey: private','CODEBUDDY_API_KEY=private','{"apiKey":"private"}']};
  }};
  const out=await roundtrip(['get','list','accounts','accountChange','resumeAccount','testProfile'].map((op,i)=>request(i,'call',{op})).join(''),handlers);
  assert.doesNotMatch(JSON.stringify(out),/private|ck_|CODEBUDDY_API_KEY/);
  assert.equal(out[0].value.nested[0].name,'主号');
  assert.ok(out.slice(1).every(x=>x.error));
});
test('WO-08 heartbeat only checks a connected idle controlled page and expires without navigating to login',async t=>{
  const {cloud,tabs,events,state}=cloudFixture(t);
  await cloud.navigate({action:'tasks'});
  const [c]=tabs;
  cloud.state().loading=false;
  let pings=0;
  c.executeJavaScriptInIsolatedWorld=async(world,[{code}])=>{
    assert.equal(world,1001);assert.match(code,/HEAD/);pings++;return false;
  };
  state.busy=true;await cloud.heartbeat();state.busy=false;
  cloud.state().connected=false;await cloud.heartbeat();
  cloud.state().connected=true;c.url='https://www.istudyway.com.cn/zhihuiyun/login/pc/login.html#/';
  await cloud.heartbeat();
  assert.equal(pings,0);
  c.url=tasks;await cloud.heartbeat();assert.equal(pings,1);
  c.url='https://www.istudyway.com.cn/zhihuiyun/readoverhomework/index.html#/';
  c.executeJavaScript=async code=>{
    assert.match(code,/\("locate",\{"checkSession":true,"heartbeat":true\}\)$/);
    pings++;return {expired:true};
  };
  await cloud.heartbeat();await cloud.heartbeat();
  assert.equal(pings,2);assert.ok(cloud.state().expired&&!cloud.state().connected);
  assert.deepEqual(events,[]);
});

test('WO-08 desktop IPC resumes explicitly with the same route, sanitizes lastRun, hides to tray and flushes on quit',async t=>{
  const {root}=fixture(t),noop=()=>{},events=[],workers=[],lifecycle=[],queries=[];
  let window,ipc,menu,ready,isBusy,login;
  class Window extends EventEmitter{
    constructor(){super();window=this;}
    webContents=Object.assign(new EventEmitter(),{session:{setPermissionRequestHandler:noop},
      setWindowOpenHandler:noop,send:(_,evt)=>events.push(evt),mainFrame:{}});
    isDestroyed(){return false;}
    isFullScreen(){return false;}
    isMinimized(){return false;}
    loadFile(){}
    focus(){}
    hide(){lifecycle.push('hide');}
    show(){lifecycle.push('show');}
    close(){this.emit('close',{preventDefault:noop});}
  }
  class Tray extends EventEmitter{
    setContextMenu(items){menu=items;}
    setToolTip(){}
    destroy(){lifecycle.push('destroy');}
  }
  const app=Object.assign(new EventEmitter(),{getPath:()=>root,setAppUserModelId:noop,quit:()=>{app.emit('before-quit');window.close();},
    requestSingleInstanceLock:()=>true,whenReady:()=>({then:fn=>{ready=fn();}})});
  const {PassThrough}=require('node:stream');
  const mocks={
    electron:{app,BrowserWindow:Window,Tray,nativeImage:{createFromPath:()=>({isEmpty:()=>false,resize:noop})},
      ipcMain:{handle:(_,fn)=>{ipc=fn;}},Menu:{setApplicationMenu:noop,buildFromTemplate:x=>x},
      safeStorage:{isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async()=>Buffer.from('encrypted')},
      powerSaveBlocker:{start:noop,isStarted:()=>false}},
    './cloud.cjs':{register:(_send,_capture,busy)=>{isBusy=busy;},saveAccount:()=>assert.ok(!isBusy()),cancelSave:noop,hide:noop,flush:async()=>lifecycle.push('flush'),close:()=>lifecycle.push('close')},
    './agent-bridge.cjs':{start:noop},
    'node:child_process':{fork:(script,args,opts)=>{
      assert.ok(!Object.keys(opts.env).some(k=>/^CODEBUDDY_(API_KEY|AUTH_TOKEN|BASE_URL|INTERNET_ENVIRONMENT|CONFIG_DIR)$/i.test(k)));
      assert.equal(opts.env.JW_MODEL_CATALOG,path.join(root,'model-catalog.json'));
      if(script.endsWith('auth.cjs'))return login=Object.assign(new EventEmitter(),{stderr:new PassThrough()});
      const worker=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),send:m=>{
        if(m.type!=='listModels'){worker.request=m;workers.push(worker);return;}
        queries.push(m);
        const data=m.engine==='doubao'?{ok:false,error:'未登录'}:{ok:true,models:[{name:'测试模型',cliId:'new-id',credits:0,efforts:['max','medium']}]};
        worker.emit('message',{type:'result',data});worker.emit('close');
      }});
      return worker;
    }},
    'node:fs':{...fs,existsSync:()=>true}
  };
  mocks['./controller.cjs']=require('./fixture.cjs').controllerModule(mocks);
  const file=require.resolve('../main.cjs'),local=require('node:module').createRequire(file);
  require('node:vm').compileFunction(fs.readFileSync(file,'utf8'),['require','__dirname'],{filename:file})(
    name=>mocks[name]||local(name),path.dirname(file));
  await ready;
  const call=async(op,b={})=>{
    const reply=await ipc({sender:window.webContents,senderFrame:window.webContents.mainFrame},op,b);
    assert.doesNotMatch(JSON.stringify(reply),/private|ck_/);
    if(reply.error)throw Error(reply.error);
    return reply.value;
  };
  assert.equal((await call('init')).resident,false);
  assert.equal((await call('init')).modelCatalog.doubao.source,'builtin');
  await assert.rejects(call('refreshModels',{engine:'auto'}),/参数/);
  const refreshed=await call('refreshModels');
  assert.deepEqual(refreshed.results.map(r=>r.ok),[false,true]);
  assert.equal(refreshed.results[0].error,'未登录');
  assert.deepEqual(refreshed.models.codebuddy,['测试模型']);
  assert.deepEqual(refreshed.modelCatalog.codebuddy.models[0].efforts,['max']);
  assert.equal(refreshed.models.doubao.length,20);
  assert.deepEqual(events.at(-1),{type:'modelsUpdated',data:{models:refreshed.models,modelCatalog:refreshed.modelCatalog}});
  assert.deepEqual((await call('init')).modelCatalog,refreshed.modelCatalog);
  assert.equal(queries.length,2);
  assert.ok(!fs.existsSync(path.join(root,'cli-usage.json')));
  await call('saveCloudAccount',{consent:true});
  const {id}=await call('create',{kind:'local'});
  const settings={...require('../workspace.cjs').defaults,model:'DeepSeek V4.1 Flash',engine:'codebuddy',effort:'high'};
  const job={...require('../demo.cjs').rubric,source:'local'};
  const x=await call('save',{job,id,settings,final:true});
  const review=await call('review',{id,mode:'full',job:x.job,settings});
  const add=(environment,name)=>call('accountChange',{action:'save',environment,name,apiKey:'private-key-1234'});
  const next=(await add('internal','主号')).account.profiles[0].id;
  const other=(await add('global','国际')).account.profiles[1].id;
  await call('start',{id,mode:'full',ok:true,review});
  const dir=path.join(root,'jobs',id);
  fs.copyFileSync(path.join(__dirname,'../sample/P01.png'),path.join(dir,'papers/P01.png'));
  const {marks,...checkpoint}=await require('../../engine/local-source.cjs')(path.join(dir,'records'),job).page('info');
  const w=workers[0];
  w.emit('message',{type:'checkpoint',data:checkpoint});
  assert.equal(w.request.cli.profileId,'qr');
  w.stdout.write('CODEBUDDY_AUTH_TOKEN=private\nprivate-key-1234\nck_private\n');
  w.emit('message',{type:'result',data:{ok:false,error:'apiKey=private',reason:'quotaExhausted'}});
  w.emit('close');
  const stop=events.at(-1).data;
  assert.ok(stop.resumeToken);assert.equal(stop.interruption.pending,0);
  assert.equal(workers.length,1);
  assert.doesNotMatch(JSON.stringify(events),/private|ck_/);
  assert.doesNotMatch(fs.readFileSync(path.join(root,'jobs',id,'desktop.json'),'utf8'),/private|ck_/);
  const resume=(profileId,token=stop.resumeToken)=>call('resumeAccount',{id,token,profileId});
  await assert.rejects(resume(next,'wrong'));await assert.rejects(resume(other));
  assert.equal(workers.length,1);
  await resume(next);
  assert.equal(workers.length,2);
  assert.equal(workers[1].request.cli.env.CODEBUDDY_API_KEY,'private-key-1234');
  assert.equal(workers[1].request.data.mode,'full');
  assert.doesNotMatch(JSON.stringify(workers[1].request.data),/private/);
  workers[1].emit('message',{type:'result',data:{ok:true}});
  workers[1].emit('close');
  await assert.rejects(resume(next));
  await call('accountChange',{action:'save',environment:'custom',name:'专用',baseUrl:'https://gateway.test/chat',apiKey:'private-key-1234'});
  const saved=await call('codebuddyStatus');
  assert.deepEqual(saved.map(x=>x.site),['internal','internal','global','custom']);
  assert.equal(saved.find(x=>x.active).profileId,next);
  assert.doesNotMatch(JSON.stringify(saved.map(({profileId,...rest})=>rest)),/tail|baseUrl|gateway|1234|apiKey|serviceRoute/);
  await assert.rejects(call('switchCodebuddy',{profileId:'new'}));
  await call('switchCodebuddy',{profileId:'qr'});
  assert.deepEqual(queries.slice(2).map(q=>q.cli.profileId),[next,'qr']);
  await call('autoSwitch',{enabled:true});
  assert.ok((await call('init')).autoSwitch);
  const start=async()=>call('start',{id,mode:'full',ok:true,review:await call('review',{id,mode:'full',job:x.job,settings})});
  const interrupt=(worker,c,reason='authFailed')=>{
    worker.emit('message',{type:'checkpoint',data:c});
    worker.emit('message',{type:'result',data:{ok:false,error:reason,reason}});
  };
  await start();
  await assert.rejects(call('switchCodebuddy',{profileId:next}),/进行中/);
  interrupt(workers[2],checkpoint);
  assert.equal(workers.length,3);
  workers[2].emit('close');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(workers[3].request.cli.profileId,next);
  interrupt(workers[3],checkpoint,'rateLimited');
  workers[3].emit('close');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(workers.length,4);
  await start();
  interrupt(workers[4],{...checkpoint,checksum:'changed'});
  workers[4].emit('close');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(workers.length,5);
  assert.equal(events.at(-1).type,'finished');
  // Cancellation while the keychain is busy must leave the old account active.
  let release;
  const storage=mocks.electron.safeStorage;
  const encrypt=storage.encryptStringAsync;
  storage.encryptStringAsync=()=>new Promise(resolve=>{release=resolve;});
  await start();
  interrupt(workers[5],checkpoint);
  workers[5].emit('close');
  await new Promise(resolve=>setImmediate(resolve));
  await call('stop');
  release(Buffer.from('encrypted'));
  await new Promise(resolve=>setImmediate(resolve));
  storage.encryptStringAsync=encrypt;
  assert.equal(workers.length,6);
  assert.equal((await call('codebuddyStatus')).find(x=>x.active).profileId,next);
  assert.ok(!events.at(-1).data.resumeToken);
  const ledger=path.join(dir,'records',checkpoint.scope+'.json');
  fs.mkdirSync(path.dirname(ledger),{recursive:true});
  for(const entry of [{state:'已发起待核',plan:[{id:'p'}]},{state:'已核对',plan:[{id:'p',teacher:{pending:true}}]}]){
    fs.writeFileSync(ledger,JSON.stringify([entry]));
    await start();
    const n=workers.length;
    interrupt(workers.at(-1),checkpoint);
    workers.at(-1).emit('close');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(workers.length,n);
    assert.ok(!events.at(-1).data.resumeToken);
  }
  const count=queries.length;
  await call('auth',{engine:'doubao'});
  login.emit('close',1);
  assert.equal(queries.length,count);
  await call('auth',{engine:'doubao'});
  login.emit('close',0);
  assert.equal(queries.length,count+1);
  assert.equal(queries.at(-1).engine,'doubao');
  await call('resident',{enabled:true});
  assert.equal(require('../workspace.cjs').residentPreference(root),true);
  assert.deepEqual(menu.map(x=>x.label).filter(Boolean),['显示主窗口','查看阅卷进度','彻底退出']);
  window.close();assert.deepEqual(lifecycle,['hide']);
  menu[1].click();assert.equal(events.at(-1).type,'showProgress');
  menu.at(-1).click();await new Promise(resolve=>setImmediate(resolve));
  app.emit('will-quit');
  assert.deepEqual(lifecycle,['hide','show','flush','close','destroy']);
});

test('WO-09 report is recognizable without exposing the DOM or permitting any click',async()=>{
  const c=documentFixture(center+'#/report?phone=private');
  c.add('13900001111','结束阅卷');
  c.add('张老师','进入');
  assert.equal(pageInfo(c.url).navigation,false);
  assert.deepEqual(await readPage(c),{url:center+'#/report',title:'评阅监控',lines:[],buttons:[]});
  await assert.rejects(readPage(c,{match:'进入',contextMatch:''}),/只能/);
  await assert.rejects(readPage(c,{match:'结束阅卷',contextMatch:''}),/只能/);
  assert.deepEqual(c.clicked,[]);
  assert.equal(c.reads,0);
});
test('WO-09 peerStats and job snapshots expose no teacher roster via the agent bridge',async()=>{
  const p={currentIndex:0,fetchedAt:42,summaries:[{groupAvg:6,teacherName:'private'}],
    blocks:[{type:1,markingBlockAttrId:'attr',teachers:[{teacherName:'private',phone:'13900001111'}]}]};
  const replies=await roundtrip(['peerStats','get','save','capture'].map((op,i)=>request(i,'call',{op})).join(''),
    {...api,call:async()=>({peerStats:p})});
  assert.equal(replies[0].value.peerStats.blocks[0].markingBlockAttrId,'attr');
  assert.ok(replies.slice(1).every(r=>!r.value.peerStats.blocks));
  for(const {value} of replies){
    assert.equal(value.peerStats.groupAvg,6);
    assert.doesNotMatch(JSON.stringify(value),/private|13900001111|teacherName|teachers/);
  }
});
test('WO-09 cloud monitoring requires a bound paper tab and discards results across navigation',async t=>{
  const {cloud,tabs}=cloudFixture(t);
  await cloud.navigate({action:'tasks'});
  const [c]=tabs;
  c.url=center+'#/report?teacher=private';
  assert.equal(cloud.agentPages()[0].key,'report');
  await assert.rejects(cloud.page('peerStats',{}),/普通单份/);
  c.url='https://www.istudyway.com.cn/zhihuiyun/readoverhomework/index.html#/';
  await assert.rejects(cloud.page('peerStats',{}),/本题阅卷页/);
  const arg={scope:'a'.repeat(64),binding:'b'.repeat(64),target:{question:'18',block:'18',maxScore:10,step:.5}};
  c.executeJavaScript=async code=>{
    assert.ok(code.endsWith('("peerStats",'+JSON.stringify(arg)+')'));
    c.url=tasks;
    return {private:'discarded'};
  };
  await assert.rejects(cloud.page('peerStats',arg),/阅卷页已切换/);
});
