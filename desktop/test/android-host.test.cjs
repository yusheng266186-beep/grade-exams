'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const {duplexPair}=require('node:stream');
const {start,nativeClient,storageFor}=require('../../android/host/android-host.cjs');

async function listen(t,server){
  try{
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  }catch(e){
    if(e.code!=='EPERM'||process.env.CODEX_SANDBOX!=='seatbelt')throw e;
    t.diagnostic('Sandbox denied TCP listen. Using HTTP over duplex streams for both servers.');
    const servers=new Map();
    t.mock.method(http.Server.prototype,'listen',function(port){
      if(servers.has(port))return process.nextTick(()=>this.emit('error',Object.assign(Error(),{code:'EADDRINUSE'})));
      if(!port)port=32100+servers.size;
      servers.set(port,this);
      this.address=()=>({port});
      process.nextTick(()=>this.emit('listening'));
      return this;
    });
    t.mock.method(http.Agent.prototype,'createConnection',options=>{
      const [client,peer]=duplexPair();
      for(const socket of [client,peer])socket.setTimeout=socket.setNoDelay=socket.setKeepAlive=()=>socket;
      servers.get(+options.port).emit('connection',peer);
      return client;
    });
    server.listen(0);
    await once(server,'listening');
  }
  return server.address().port;
}
function request(url,headers={},data){
  return new Promise((resolve,reject)=>{
    http.request(url,{headers:{...headers,Connection:'close'},method:data?'POST':'GET'},resolve)
      .on('error',reject).end(data&&JSON.stringify(data));
  });
}
async function read(res){
  let text='';res.setEncoding('utf8');
  for await(const part of res)text+=part;
  return text;
}
test('Android host serves the shared UI, authenticates desk/SSE and uses native storage and SAF', {timeout:15000}, async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'android-host-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const calls=[],out=path.join(home,'rubric.json');
  let exported,dim;
  const bridge=http.createServer(async(req,res)=>{
    if(req.headers['x-bridge-token']!=='mock-secret')return res.writeHead(401).end('{}');
    const {op,body}=JSON.parse(await read(req));
    calls.push(op);
    if(op==='dim')dim=body;
    let value=true;
    if(op==='vault.encrypt')value=Buffer.from('mock:'+body.text).toString('base64');
    if(op==='vault.decrypt')value=Buffer.from(body.cipher,'base64').toString().slice(5);
    if(op==='save')value={filePath:out,canceled:false};
    if(op==='commit')exported=JSON.parse(fs.readFileSync(body.filePath,'utf8'));
    res.end(JSON.stringify({value}));
  });
  const port=await listen(t,bridge);
  t.after(()=>bridge.close());
  const url='http://127.0.0.1:'+port;
  let ready;
  t.mock.method(console,'log',line=>{if(line.startsWith('ANDROID_HOST_READY '))ready=JSON.parse(line.split(' ')[1]);});
  const server=await start({ANDROID_USER_DATA:home,ANDROID_RUNTIME_DIR:home,ANDROID_TEMP:home,ANDROID_NODE_BIN:process.execPath,
    ANDROID_HOST_PORT:port,ANDROID_BRIDGE_URL:url,ANDROID_BRIDGE_TOKEN:'mock-secret'});
  t.after(()=>{server.closeAllConnections();server.close();});
  assert.notEqual(ready.port,port);
  const host='http://127.0.0.1:'+ready.port,headers={'X-Desk-Token':ready.token};
  const call=async(op,body)=>JSON.parse(await read(await request(host+'/api/desk',headers,{op,body})));
  assert.deepEqual(JSON.parse(await read(await request(host+'/api/health'))),{ok:true,port:ready.port});
  const html=await read(await request(host+'/index.html',headers));
  assert.match(html,/connect-src 'self'/);
  assert.match(html,/img-src 'self' data: blob:/);
  assert.match(html,/src="\/android-preload.js".*src="app.js"/);
  assert.ok(html.includes(ready.token));
  assert.ok(!(await read(await request(host+'/index.html'))).includes(ready.token));
  for(const name of ['android-preload.js','engine/scoring.js','engine/review.js','orchestrator/model-presets.js','mobile.css','node_modules/katex/dist/katex.min.js']){
    const res=await request(host+'/'+name);
    assert.equal(res.statusCode,200,name);await read(res);
  }
  for(const endpoint of ['desk','portal','events']){
    const res=await request(host+'/api/'+endpoint,{'X-Desk-Token':'bad'},endpoint==='events'?null:{op:'init'});
    assert.equal(res.statusCode,401);await read(res);
  }
  const {value:init}=await call('init');
  assert.equal(init.platform,'android');assert.equal(init.components.doubao,false);
  const native=await request(host+'/api/native',{'X-Bridge-Token':'mock-secret'},{body:{
    profileId:'default',visible:true,seq:1,tabs:[
      {id:1,visit:1,active:true,url:taskPage.replace('markingTask','report')},
      {id:2,visit:2,url:taskPage.replace('markingTask','chooseBlock?sid=private')}
    ]
  }});
  assert.equal(native.statusCode,200);await read(native);
  const {value:pages}=await call('cloudPages');
  assert.equal(pages.length,2);
  assert.doesNotMatch(pages[1].url,/private/);
  const {value:inspected}=await call('inspectCloud');
  const entry=inspected.pages[1].entry;
  assert.equal(entry.text,'选择题块');
  assert.equal((await call('clickCloudEntry',{match:entry.text,contextMatch:entry.context})).value,true);
  assert.equal((await call('cloudNavigate',{action:'selectPane',id:1})).value,true);
  assert.equal((await call('androidDim')).value,true);
  assert.deepEqual(dim,{on:true});
  const {value:job}=await call('create',{kind:'local'});
  assert.ok(job.id);
  assert.equal((await call('export',{id:job.id,kind:'rubric'})).value,true);
  assert.deepEqual(exported,job.job);
  assert.ok(!fs.existsSync(out));
  const events=await request(host+'/api/events?token='+ready.token);
  assert.match(events.headers['content-type'],/text\/event-stream/);
  t.after(async()=>{
    events.destroy();
    await new Promise(resolve=>setImmediate(resolve)); // Release the SSE heartbeat before mocking timers.
  });
  const saved=await call('saveCloudAccount',{profileId:'default',account:'模拟教师',password:'example',consent:true});
  assert.ifError(saved.error);
  let frames='';
  for await(const part of events){
    frames+=part;
    if(frames.includes('"remembered":true'))break;
  }
  assert.match(frames,/event: desk-event\ndata: .*"type":"online"/);
  const vault=storageFor(nativeClient(url,'mock-secret'));
  const cipher=await vault.encryptStringAsync('本机测试');
  assert.ok(Buffer.isBuffer(cipher));
  assert.deepEqual(await vault.decryptStringAsync(cipher),{result:'本机测试'});
  assert.deepEqual(calls.filter(op=>op.startsWith('vault.')),['vault.available','vault.encrypt','vault.encrypt','vault.decrypt']);
});

test('Web preload preserves desktop reply envelopes and follows the current cloud profile',async()=>{
  const requests=[],window={};
  let receive;
  const document={currentScript:{dataset:{token:'session'},removeAttribute(){}}};
  const fetch=async(url,{headers,body})=>{
    assert.equal(headers['X-Desk-Token'],'session');
    const data=JSON.parse(body);
    requests.push(data);
    return {json:async()=>data.op==='fail'?{error:'失败'}:{value:data.op==='online'?{profileId:'default'}:true}};
  };
  class EventSource{
    constructor(url){assert.equal(url,'/api/events?token=session');}
    addEventListener(name,fn){assert.equal(name,'desk-event');receive=fn;}
  }
  require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../../android/host/preload-web.js'),'utf8'),{window,document,fetch,EventSource});
  assert.deepEqual(await window.desk.call('online'),{value:{profileId:'default'}});
  assert.deepEqual(await window.desk.call('fail'),{error:'失败'});
  assert.equal(await window.portalRoute('work'),true);
  assert.equal(requests.at(-1).args.profileId,'default');
  window.desk.listen(()=>{});
  receive({data:JSON.stringify({type:'cloud',data:{profileId:'second'}})});
  await window.portalRoute('select',{id:9});
  assert.deepEqual(requests.at(-1).args,{profileId:'second',id:9});
  await window.desk.call('exportJob',{id:9,path:'unused'});
  assert.deepEqual(requests.at(-1).body,{id:9});
});

test('Android paper lock keeps the teacher, tab and visit fixed through a submit',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'android-cloud-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const {createCloud}=require('../../android/host/cloud.cjs');
  const binding='a'.repeat(64),scope='b'.repeat(64),ops=[];
  const cloud=createCloud(home,{},async(op,b)=>{
    if(op!=='evalAsync')return;
    assert.match(b.script,/async function onPaper/);
    ops.push(b.script.includes(')("submit",')?'submit':'locate');
    return {ready:true,binding,scope};
  });
  cloud.register(()=>{},()=>true,()=>{});
  t.after(()=>cloud.close());
  const change=visit=>cloud.changed({profileId:'default',visible:false,seq:visit,
    tabs:[{id:1,visit,url:'https://www.istudyway.com.cn/zhihuiyun/readoverhomework/index.html#/',active:true}]});
  change(1);
  const doc=await cloud.lock({scope,binding,job:{question:'18',block:'18',step:1,maxScore:10}});
  await doc.page('submit');
  assert.deepEqual(ops,['locate','locate','submit']);
  change(2);
  await assert.rejects(doc.page('submit'),e=>e.notSent===true);
  assert.equal(ops.length,3);
});

test('WO-21 Android inspects the selected cloud visit and uses shared visiblePage for entry clicks',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'android-nav-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const {createCloud}=require('../../android/host/cloud.cjs');
  const center='https://www.istudyway.com.cn/zhihuiyun/dajingOnlineReading/index.html#/';
  const scripts=[],button={text:'进入题块',context:'期末 数学 进入题块',index:0};
  const cloud=createCloud(home,{},async(op,b)=>{
    if(op!=='evalAsync')return;
    scripts.push(b);
    assert.match(b.script,/function visiblePage/);
    return b.script.endsWith(',null)')?{lines:['期末'],buttons:[button]}:button;
  });
  cloud.register(()=>{},()=>false,()=>{});
  t.after(()=>cloud.close());
  const select=(visit,url)=>cloud.changed({profileId:'default',visible:true,seq:visit,
    tabs:[{id:2,active:true,visit,url}]});
  select(1,center+'chooseBlock?sid=private');
  const overview=await cloud.inspect();
  assert.equal(overview.url,center+'chooseBlock');
  assert.deepEqual(overview.buttons,[button]);
  const args={action:'clickText',match:'进入题块',contextMatch:'期末'};
  const picked=await cloud.navigate(args);
  assert.equal(picked.text,button.text);
  assert.match(scripts[1].script,/"match":"进入题块","contextMatch":"期末"/);
  assert.equal(scripts[1].visit,1);
  select(2,center+'report?sid=private');
  assert.deepEqual((await cloud.inspect()).lines,[]);
  await assert.rejects(cloud.navigate(args),/只能/);
  select(3,center+'login');
  await assert.rejects(cloud.inspect(),/登录/);
  assert.equal(scripts.length,2);
});

test('Touch reader pans, pinches around the midpoint and resumes one-finger panning',()=>{
  const handlers={},moves=[];
  const pane={addEventListener:(type,fn)=>handlers[type]=fn,setPointerCapture(){},querySelectorAll:()=>[],
    scrollBy:(x,y)=>moves.push([x,y]),getBoundingClientRect:()=>({left:0,top:0}),clientLeft:0,clientTop:0};
  const modal={querySelector:key=>key.startsWith('.paper-view')?pane:null,addEventListener(){}};
  const context={zoom:100,calm:()=>true,modal,document:{getElementById:()=>modal,addEventListener(){}},
    window:{addEventListener(){}},matchMedia:()=>({addEventListener(){}})};
  require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../ui/motion.js'),'utf8')+'\nviewMotion.enableZoom();',context);
  const touch=(type,pointerId,clientX,clientY)=>handlers['pointer'+type]({pointerId,clientX,clientY,pointerType:'touch'});
  touch('down',1,90,90);touch('move',1,70,60);
  assert.deepEqual(moves.at(-1),[20,30]);
  touch('down',2,170,60);touch('move',2,270,60);
  assert.equal(context.zoom,200);assert.deepEqual(moves.at(-1),[-50,0]);
  touch('up',2);touch('move',1,80,70);
  assert.deepEqual(moves.at(-1),[-10,-10]);
  touch('cancel',1);touch('move',1,0,0);
  assert.equal(moves.length,3);
  context.zoom=100;
  const img={style:{},getBoundingClientRect:()=>({left:0,top:0,width:context.zoom,height:context.zoom,bottom:context.zoom})};
  pane.querySelectorAll=()=>[img];
  const target={closest:()=>img};
  function tap(timeStamp,clientX=60,type='up'){
    const point={target,pointerId:7,pointerType:'touch',timeStamp,clientX,clientY:40};
    handlers.pointerdown(point);
    handlers['pointer'+type]({...point,type:'pointer'+type,timeStamp:timeStamp+50});
    handlers.lostpointercapture(point);
  }
  tap(10);tap(100,5);tap(190,5,'cancel');tap(300,5);tap(1000);
  assert.equal(context.zoom,100);
  tap(1180);
  assert.equal(context.zoom,220);
  assert.deepEqual(moves.at(-1),[72,48]);
  tap(1360);tap(1530);
  assert.equal(context.zoom,100);
  assert.equal(img.style.width,'100%');
});


test('WO-19 score shortcuts deduplicate actual ratings and keep increments on the scoring grid',()=>{
  const {quickScores,adjustScore}=require('../../engine/review.js');
  const job={step:.5,maxScore:10},row={score:6,result:{a:{total:5},b:{total:6},c:{total:7.5}}};
  assert.deepEqual([...quickScores(row,job).keys()],[0,10,6,5,7.5]);
  assert.deepEqual([...quickScores({score:0,result:{a:{total:10}}},job).keys()],[0,10]);
  for(const [v,d,n] of [[0,-1,0],[10,1,10],[9.5,1,10],[6,-1,5.5],[5.2,1,5.5],[5.2,-1,5]])
    assert.equal(adjustScore(v,d,job),n);
  assert.equal(adjustScore(6,1,{...job,step:1}),7);
});

if(process.env.GRADE_TEST_WITH_PAGE)test('WO-19 desktop and Android layouts, grading controls, score drawer and chat',async()=>{
  await require(process.env.GRADE_TEST_WITH_PAGE)(async page=>{
    const errors=await require('./review-ui.cjs').reviewFixture(page,1360,910);
    const js=code=>page.evaluate(code);
    const click=cmd=>page.locator('[data-cmd="'+cmd+'"]:visible').first().click();
    const fit=async selectors=>{
      const overflow=await page.evaluate(s=>[...document.querySelectorAll(s)]
        .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1)
        .map(e=>[e.id||e.className,e.scrollWidth,e.clientWidth]),selectors);
      assert.deepEqual(overflow,[],selectors);
    };
    const layout='html,body,#bar,#stage,#dock,#modal,.dialog-main,.dialog-foot,.sheet-grid,#sheetNotes,#recordTable,.roll tr,.assist-entry';
    await fit(layout);
    for(const platform of ['darwin','win32']){
      await page.evaluate(platform=>{env.platform=platform;render();},platform);
      assert.equal(await page.locator('.android-monitor').count(),0);
    }
    await click('go:records');
    assert.equal(await js('getComputedStyle($("#recordTable tr")).display'),'table-row');
    await fit(layout);
    await click('detail:0');
    assert.ok(await page.locator('#sheetNotes').isVisible());
    assert.ok(await page.locator('#sheetSummary').isHidden());
    await fit(layout);
    await click('close');
    await page.setViewportSize({width:390,height:844});
    await js(`env.platform='android';env.components.doubao=false;document.body.classList.remove('mac');
      const originalCall=desk.call;window.ops=[];
      desk.call=async(op,args)=>{
        ops.push(op);
        if(op==='brainConfig')return {value:args};
        return originalCall(op,args);
      };
      state.page='run';render(true)`);
    await fit(layout);
    await click('androidDim');await click('pauseAfterBatch');
    assert.deepEqual(await js('ops.slice(-2)'),['androidDim','pauseAfterBatch']);
    await js(`dismissToast();state.active=null;state.page='records';
      Object.assign(d().rows[0],{warning:'critical',result:{a:{total:4},b:{total:5},c:{total:4.5}}});
      render(true)`);
    await fit(layout);
    assert.equal(await js('getComputedStyle($("#recordTable tbody tr")).display'),'grid');
    await click('detail:0');
    await page.waitForSelector('#sheetImage img');
    assert.ok(await js('$("#sheetImage").clientHeight>innerHeight*.8'));
    await fit(layout);
    const client=await page.context().newCDPSession(page);
    const doubleTap=async()=>{
      const {x,y,width,height}=await page.locator('#sheetImage').boundingBox();
      for(let i=0;i<2;i++){
        await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x+width*.6,y:y+height*.5}]});
        await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }
    };
    await doubleTap();assert.equal(await js('zoom'),220);
    await doubleTap();assert.equal(await js('zoom'),100);
    await client.detach();
    await click('foldNotes');
    await fit(layout);
    await click('quick:10');await click('scoreStep:1');
    assert.equal(await page.inputValue('#newScore'),'10');
    await click('scoreStep:-1');
    assert.equal(await page.inputValue('#newScore'),'9.5');
    assert.ok(await js('document.activeElement!==$("#newScore")'));
    await click('foldNotes');await click('sheet:next');
    assert.equal(await page.innerText('#sheetCount'),'2 / 40');
    await click('close');await click('blind');
    assert.doesNotMatch(await page.innerText('#sheetSummary'),/分|核实/);
    await click('foldNotes');await click('sheet:next');
    assert.ok(await page.locator('#sheetNotes').isHidden());
    await click('close');
    await js("questionDialog({prompt:'核定总分',scorePaperId:'id0'})");
    await click('quick:5');await click('scoreStep:-1');
    assert.equal(await page.inputValue('#response'),'4.5');
    await click('close');await click('assistant');
    await fit(layout);
    await page.click('#brainFold');
    assert.ok(await page.locator('#brainControls').isHidden());
    assert.equal(await page.getAttribute('#brainCamera','capture'),'environment');
    for(const [op,id] of [['camera','brainCamera'],['upload','brainFile']]){
      const picker=page.waitForEvent('filechooser');
      await click('assistant:'+op);
      const chooser=await picker;
      assert.equal(await chooser.element().getAttribute('id'),id);
      await chooser.setFiles([]);
    }
    await page.fill('#assistText','查看进度');await click('assistant:ask');
    await js(`for(let i=0;i<5;i++)assistantUI.event({type:'tool',toolId:i,status:'completed',name:'list_jobs'})`);
    await page.waitForSelector('.brain-steps');
    assert.equal(await js('$(".brain-steps").open'),false);
    await page.click('.brain-steps summary');
    assert.equal(await page.locator('.brain-steps>div:visible').count(),5);
    await page.focus('#assistText');await page.setViewportSize({width:390,height:460});
    await page.waitForFunction(()=>document.querySelector('.short-chat'));
    assert.ok(await page.locator('.assist-quick').isHidden());
    await fit(layout);
    await page.waitForFunction(()=>{
      const box=s=>document.querySelector(s).getBoundingClientRect();
      return box('.dialog-foot').bottom<=innerHeight+1&&box('.brain-live').top>=box('.dialog-main').top&&
        box('#assistText').bottom<=innerHeight&&box('#assistLog').bottom<=box('.dialog-foot').top+1;
    });
    await click('close');
    await page.setViewportSize({width:390,height:844});
    await js(`window.portalRoute=async key=>window.lastRoute=key;
      integratedCloud.update({visible:true,tabs:[],login:true,error:true})`);
    await fit('#embedded,.login-layout,#remote-slot');
    await page.click('#remote-slot [data-cmd="portal:reload"]');
    assert.equal(await js('window.lastRoute'),'reload');
    assert.deepEqual(errors,[]);
  });
});

const main=path.resolve(__dirname,'../../android/app/src/main');
const kotlin=name=>fs.readFileSync(path.join(main,'java/cn/yusheng/autograding',name+'.kt'),'utf8');

test('WO-20 cloud WebViews use desktop Chrome, isolated cookies and density-based bounds',()=>{
  const cloud=kotlin('CloudWebViewManager'),activity=kotlin('MainActivity');
  const pattern=new RegExp(cloud.match(/val chrome = Regex\("""(.+?)"""/)[1]);
  const template=cloud.match(/settings.userAgentString = "(.+)"/)[1];
  const fallback=cloud.match(/\?: "(Chrome\/.+?)"/)[1];
  for(const [raw,version] of [['Linux; Android 15; wv Chrome/139.0.7339.40 Mobile Safari','139.0.7339.40'],['Android Mobile','131.0.0.0']]){
    const ua=template.replace('$chrome',raw.match(pattern)?.[0]||fallback);
    assert.equal(ua,'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/'+version+' Safari/537.36');
  }
  assert.match(cloud,/web\.useDesktopChrome\(\)/);
  assert.match(activity,/web\.useDesktopChrome\(\)/);
  assert.match(cloud,/getProfile\(web\)\.cookieManager\.apply \{\s*setAcceptCookie\(true\)\s*setAcceptThirdPartyCookies\(web, true\)/);
  assert.match(cloud,/frame\.resources\.displayMetrics\.density/);
  assert.doesNotMatch(cloud,/work\.scale|width=720/);
  assert.match(cloud,/setSupportZoom\(true\)/);
  assert.match(activity,/setSupportZoom\(false\)/);
  assert.match(activity,/cloud\.canGoBack\(\).*cloud\.goBack\(\)/);
  assert.match(activity,/setDecorFitsSystemWindows\(window, false\)/);
  assert.match(activity,/column\.setPadding\(0, 0, 0, imePx\)/);
  for(const key of ['sat','sab','sar','sal','ime-open'])assert.ok(activity.includes("'--"+key+"'"));
  const css=fs.readFileSync(require.resolve('../ui/mobile.css'),'utf8');
  const [before,narrow]=css.split('@media (max-width: 820px)');
  assert.doesNotMatch(before,/--sa[tblr]/);
  assert.match(narrow,/#bar\{[^}]*margin:calc\(6px \+ var\(--sat, env\(safe-area-inset-top, 0px\)\)\) auto 0/);
  assert.match(narrow,/#dock\{[^}]*margin:0 auto calc\(6px \+ var\(--sab, env\(safe-area-inset-bottom, 0px\)\)\)/);
});

test('WO-20 sign-in redirects once from both homes, preserves hidden state and checks expiry read-only',async t=>{
  const {base,homeUrl,pageKey,routes}=require('../cloud-core.cjs');
  const mobile=base+'login/index.html#/home?userType=1';
  for(const url of [base+'home/',mobile,mobile.split('?')[0]]){
    assert.ok(homeUrl(url));assert.equal(pageKey(url),'home');
  }
  for(const url of [base+'login/index.html#/homepage',base+'login/pc/login.html#/',mobile.replace('.cn/','.cn.example.org/')])assert.ok(!homeUrl(url));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wo20-login-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  t.mock.timers.enable({apis:['setInterval','setTimeout']});
  const calls=[],checks=[];
  let offline=true;
  const cloud=require('../../android/host/cloud.cjs').createCloud(dir,{},async(op,b)=>{
    if(op==='cloud')return calls.push(b);
    if(b.script.includes('function visibleRows'))return 'empty';
    checks.push(b.script);
    if(offline)throw Error('offline');
    return true;
  });
  cloud.register(()=>{},()=>false,()=>{});
  t.after(()=>cloud.close());
  let seq=0;
  const navigate=(url,visit,visible=true)=>cloud.changed({profileId:'default',visible,seq:++seq,tabs:[{url,visit,id:1,active:true}]});
  for(const [i,url] of [mobile,base+'home/index.html',base+'dajingOnlineReading/index.html#/'].entries()){
    navigate(base+routes.login[1],i*2);
    navigate(url,i*2+1);
    navigate(url,i*2+1,false);
    assert.ok(cloud.state().connected);
    t.mock.timers.tick(650);
    assert.deepEqual(calls.splice(0).map(b=>[b.key,b.url,b.hidden]),[
      ['flush',undefined,undefined],['open',base+routes.tasks[1],true]
    ]);
  }
  navigate(base+routes.tasks[1],8,false);
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  await tick();
  assert.deepEqual(cloud.state().tasks,[]);
  t.mock.timers.tick(600000);
  await tick();
  assert.ok(cloud.state().connected);
  offline=false;
  t.mock.timers.tick(600000);
  await tick();
  assert.equal(checks.length,2);
  assert.match(checks[0],/method:'HEAD'/);
  assert.equal(cloud.state().expired,true);
  assert.equal(cloud.state().connected,false);
  assert.equal(cloud.state().tasks,null);
  assert.deepEqual(calls,[]);
});

test('WO-20 Android fills Vue fields through the native setter without submitting or overwriting edits',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wo20-fill-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const url=require('../cloud-core.cjs').base+'login/pc/login.html#/';
  let saved,script;
  const storage={isAsyncEncryptionAvailable:()=>true,encryptStringAsync:value=>{saved=value;return Buffer.from('cipher');},
    decryptStringAsync:()=>({result:saved})};
  const cloud=require('../../android/host/cloud.cjs').createCloud(dir,storage,async(op,b)=>{script=b.script;return true;});
  cloud.register(()=>{},()=>false,()=>{});
  t.after(()=>cloud.close());
  await cloud.saveAccount({profileId:'default',account:'示例',password:'offline',consent:true});
  cloud.changed({profileId:'default',visible:true,seq:1,tabs:[{id:1,visit:1,url,active:true}]});
  await new Promise(resolve=>setImmediate(resolve));
  const events=[];
  class HTMLInputElement{
    constructor(){Object.defineProperty(this,'value',{get:()=>this.current,set(){throw Error('overridden');}});}
    set value(value){this.current=value;}
    getClientRects(){return [{}];}
    dispatchEvent(e){events.push([this.current,e.type,e.bubbles]);}
  }
  const name=new HTMLInputElement(),password=new HTMLInputElement();
  const box={querySelector:selector=>selector.includes('type=password')?password:selector.includes('账号')?name:null};
  const document={querySelector:()=>box};
  const fill=()=>require('node:vm').runInNewContext(script,{HTMLInputElement,location:{href:url},document,Event});
  assert.equal(fill(),true);
  assert.deepEqual(events,[['示例','input',true],['示例','change',true],['offline','input',true],['offline','change',true]]);
  name.current='手动编辑';
  assert.equal(fill(),false);
  assert.equal(name.current,'手动编辑');
});

test('WO-20 Android manifest references valid adaptive layers, notification and full density icons',()=>{
  const {DOMParser}=require('@xmldom/xmldom'),{PNG}=require('pngjs');
  const xml=file=>new DOMParser({onError:(_,message)=>assert.fail(message)}).parseFromString(fs.readFileSync(path.join(main,file),'utf8'),'application/xml');
  const app=xml('AndroidManifest.xml').getElementsByTagName('application')[0];
  for(const [attr,name] of [['icon','ic_launcher'],['roundIcon','ic_launcher_round']]){
    assert.equal(app.getAttribute('android:'+attr),'@mipmap/'+name);
    const icon=xml('res/mipmap-anydpi-v26/'+name+'.xml');
    for(const layer of ['background','foreground','monochrome']){
      const ref=icon.getElementsByTagName(layer)[0].getAttribute('android:drawable');
      assert.equal(ref,'@drawable/ic_launcher_'+layer);
      const vector=xml('res/'+ref.slice(1)+'.xml');
      assert.equal(vector.documentElement.getAttribute('android:width'),'108dp');
      if(layer==='background')continue;
      const group=vector.getElementsByTagName('group')[0];
      const axis=(k,v)=>v*group.getAttribute('android:scale'+k)+Number(group.getAttribute('android:translate'+k))-54;
      for(const p of Array.from(group.getElementsByTagName('path'))){
        const nums=p.getAttribute('android:pathData').match(/-?[\d.]+/g);
        for(let i=0;i<nums.length;i+=2)assert.ok(Math.hypot(axis('X',nums[i]),axis('Y',nums[i+1]))<=33);
      }
    }
    for(const [density,size] of Object.entries({mdpi:48,hdpi:72,xhdpi:96,xxhdpi:144,xxxhdpi:192})){
      const png=PNG.sync.read(fs.readFileSync(path.join(main,'res/mipmap-'+density,name+'.png')));
      assert.deepEqual([png.width,png.height],[size,size]);
      if(attr==='roundIcon')for(let y=0;y<size;y++)for(let x=0;x<size;x++){
        const d=Math.hypot(x+.5-size/2,y+.5-size/2)-size/2;
        if(Math.abs(d)>.75)assert.equal(png.data[(x+y*size)*4+3],d>0?0:255);
      }
    }
  }
  assert.match(kotlin('GradingService'),/setSmallIcon\(R.drawable.ic_stat_grading\)/);
  assert.equal(xml('res/drawable/ic_stat_grading.xml').documentElement.getAttribute('android:width'),'24dp');
});

if(process.env.GRADE_TEST_WITH_PAGE)test('WO-20 Android insets, system back, keyboard and cloud bounds',async()=>{
  await require(process.env.GRADE_TEST_WITH_PAGE)(async page=>{
    const errors=await require('./review-ui.cjs').reviewFixture(page,390,844);
    await page.waitForSelector('#bar .brand');
    const js=src=>page.evaluate(src);
    await js(`env.platform='android';env.components.doubao=false;document.body.classList.remove('mac');
      const style=document.documentElement.style;
      style.setProperty('--sat','44px');style.setProperty('--sab','24px');
      state.active=null;state.page='home';deskNav.clear();render(true)`);
    assert.deepEqual(await js('[bar.getBoundingClientRect().top,innerHeight-dock.getBoundingClientRect().bottom]'),[50,30]);
    assert.equal(await js('deskNav.handleBack()'),false);
    await js("command('go:records')");
    await js("command('detail:0')");
    assert.ok(await js("$('.sheet-grid .spread').getBoundingClientRect().top>=44&&$('.dialog-foot button').getBoundingClientRect().bottom<=820"));
    assert.equal(await js('deskNav.handleBack()'),true);
    assert.equal(await js('modal.open'),false);
    assert.equal(await js('deskNav.handleBack()'),true);
    await page.waitForFunction("state.page==='home'");
    assert.equal(await js('deskNav.handleBack()'),false);
    await js("command('assistant')");
    await page.focus('#assistText');
    await js("document.documentElement.style.setProperty('--sab','0px')");
    await page.setViewportSize({width:390,height:460});
    await page.waitForSelector('.short-chat');
    assert.ok(await js(`!modal.style.getPropertyValue('--chat-height')&&$('.dialog-foot').getBoundingClientRect().bottom===460&&
      $('#assistText').getBoundingClientRect().bottom<460`));
    await page.setViewportSize({width:390,height:740});
    await js(`close();document.documentElement.style.setProperty('--sat','0px');document.documentElement.style.setProperty('--sab','24px');
      window.portalRoute=()=>{};integratedCloud.update({visible:true,tabs:[],login:true,loading:true})`);
    assert.ok(await js(`$('.platform-bar').getBoundingClientRect().top===0&&
      getComputedStyle(dock).display==='none'&&$('#remote-slot').getBoundingClientRect().bottom===innerHeight-24&&
      $('#embedded').getBoundingClientRect().bottom===innerHeight&&!$('.cloud-scale')`));
    assert.ok(await js(`[document.body,bar,stage,dock,$('#embedded'),$('#remote-slot')].every(e=>e.scrollWidth<=e.clientWidth+1)`));
    assert.deepEqual(errors,[]);
  });
});

const {base,routes,visibleRows}=require('../cloud-core.cjs');
const taskPage=base+routes.tasks[1];
const paperPage=base+'readoverhomework/index.html#/?pageName=高三 数学&block=18';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function androidCloud(t,evaluate){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wo22-'));
  const calls=[],events=[],matches=[];
  const cloud=require('../../android/host/cloud.cjs').createCloud(home,{},async(op,b)=>{
    if(op==='evalAsync')return evaluate(b);
    calls.push(b);
    return true;
  });
  cloud.register((type,data)=>events.push({type,data:structuredClone(data)}),()=>false,(id,p)=>matches.push(p));
  t.after(async()=>{await cloud.close();fs.rmSync(home,{recursive:true,force:true});});
  let seq=0;
  const change=(tabs,visible=true)=>cloud.changed({profileId:'default',visible,tabs,seq:++seq});
  return {home,cloud,calls,events,matches,change};
}

test('WO-22 visibleRows merges both card variants with text-only rows and waits for a real empty state',()=>{
  const node=innerText=>({innerText,getClientRects:()=>[{}],closest:()=>null,querySelectorAll:()=>[]});
  const heading=node('高三年级\n期末联考校内');
  heading.querySelectorAll=selector=>selector.includes('.ivu-tag')?[node('校内')]:[];
  const first=node(heading.innerText+'\n进行中\n考试科目：数学\n考试日期：2026-12-01 -- 2026-12-02\n进入阅卷');
  first.querySelectorAll=selector=>selector.includes('.zjks-ul-a')?[heading]:[];
  const second=node('市统考\n待批阅\n考试科目:语文 考试日期:2026年12月3日至2026年12月4日');
  const marker=node('市统考');
  marker.parentElement=second;
  const cards=[first,second];
  const read=(innerText,selectors=()=>[])=>JSON.parse(JSON.stringify(require('node:vm').runInNewContext(
    '('+visibleRows+')()',{document:{body:{innerText},querySelectorAll:selectors}})));
  const fallback='第三场\n考试科目：物理\n考试日期：2026.12.05~2026.12.06\n阅卷中';
  const text=[...cards.map(c=>c.innerText),fallback,fallback,'暂无数据'].join('\n');
  assert.deepEqual(read(text,s=>s.includes('.zjks-item')?[first]:s.includes('.yj-item-sn')?[marker]:[]),[
    ['高三年级期末联考','数学','2026-12-01 -- 2026-12-02','进行中'],
    ['市统考','语文','2026年12月3日至2026年12月4日','待批阅'],
    ['第三场','物理','2026.12.05~2026.12.06','阅卷中']
  ]);
  assert.deepEqual(read('月考\n未开始\n考试科目：化学 考试日期：2026/10/10-2026/10/11'),[
    ['月考','化学','2026/10/10-2026/10/11','未开始']]);
  assert.deepEqual(read('暂无任务',s=>s.includes('.skeleton')?[node('')]:[]),[]);
  assert.deepEqual(read('正在读取\n暂无数据'),[]);
  assert.deepEqual(read(''),[]);
  assert.equal(read('暂无相关数据'),'empty');
  assert.equal(read('登录已失效\n暂无数据'),'expired');
});

test('WO-22 empty tasks never dismiss the portal or stop polling hidden and background tabs',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const tasks=[['月考','数学','2026-12-22','待阅卷']];
  let rows='empty';
  const checked=[];
  const {cloud,change,calls}=androidCloud(t,b=>{
    checked.push(b.id);
    if(b.id===3)throw Error('页面已切换');
    return rows;
  });
  const main={id:1,visit:1,active:true,url:taskPage};
  change([main]);
  await tick();
  assert.deepEqual(cloud.state().tasks,[]);
  assert.deepEqual(await cloud.readList(),[]);
  assert.ok(!calls.some(b=>b.key==='work'));
  rows=[];
  change([{...main,active:false},{id:2,visit:2,active:true,loading:true,url:base+'home/'},
    {id:3,visit:3,url:taskPage+'?month=10'}],false);
  await tick();
  rows=tasks;
  t.mock.timers.tick(2000);
  await tick();
  assert.deepEqual(cloud.state().tasks,tasks);
  assert.deepEqual(checked.slice(-2),[1,3]);
  assert.ok(!calls.some(b=>b.key==='work'));
});

test('WO-22 manual sync opens missing tasks and reports timeouts and failed reads',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const {cloud,calls,change}=androidCloud(t,()=>{throw Error('平台响应超时');});
  assert.equal(await cloud.readList(),null);
  assert.equal(calls[0].url,taskPage);
  assert.equal(calls[0].hidden,false);
  assert.match(cloud.state().syncMessage,/同步/);
  t.mock.timers.tick(12000);
  assert.equal(cloud.state().loading,false);
  assert.match(cloud.state().syncMessage,/超时/);
  change([{id:1,visit:1,active:true,url:taskPage}]);
  await assert.rejects(cloud.readList(),/同步任务失败.*平台响应超时/);
});

test('WO-22 layout serials follow measurements independently of page state and reject zero bounds',async t=>{
  const {cloud,calls,change}=androidCloud(t);
  const tab={id:1,visit:1,active:true,loading:true,url:taskPage};
  change([tab]);change([tab]);change([tab]);
  const layout=(revision,layoutSeq,height=600)=>cloud.portal('layout',{profileId:'default',revision,layoutSeq,x:0,y:44,width:360,height});
  await layout(1,1);
  await layout(3,3,550);
  await layout(3,2);
  await layout(2,4);
  await layout(4,5,0);
  await layout(3,6,500);
  await cloud.portal('viewportMode',{mode:'zoom'});
  await cloud.portal('viewportMode',{mode:'fit'});
  change([tab],false);
  await layout(5,7);
  assert.deepEqual(calls.filter(b=>b.key==='layout').map(b=>[b.seq,b.height]),[[1,600],[2,550],[3,500]]);
  assert.deepEqual(calls.filter(b=>b.key==='viewportMode').map(b=>b.mode),['zoom','fit']);
});

test('WO-22 Android scans every paper for prompts and provides redacted navigation without binding an ambiguous tab',async t=>{
  const seen=[];
  const {cloud,calls,change}=androidCloud(t,b=>{
    if(b.script.includes('function visibleRows'))return 'empty';
    seen.push(b.id);
    return true;
  });
  const tabs=[{id:1,visit:1,url:taskPage+'?token=private',active:true},
    {id:2,visit:2,url:paperPage},{id:3,visit:3,url:paperPage+'1'}];
  change(tabs);
  await tick();
  assert.deepEqual(seen,[2,3]);
  assert.equal(cloud.state().paper,null);
  const pages=cloud.agentPages();
  assert.deepEqual(pages.map(p=>[p.id,p.key,p.ready,p.active]),[[1,'tasks',true,true],[2,'paper',true,false],[3,'paper',true,false]]);
  assert.doesNotMatch(JSON.stringify(pages),/private|pageName|block=/);
  calls.length=0;
  assert.ok(await cloud.navigate({action:'selectPane',id:2}));
  assert.ok(await cloud.navigate({action:'tasks'}));
  assert.equal(await cloud.navigate({action:'closeExtraPanes'}),2);
  assert.deepEqual(calls.map(c=>[c.key,c.id]),[['select',2],['select',1],['reload',undefined],['dismiss',2],['dismiss',3],['select',1]]);
  change([...tabs,{id:4,visit:4,url:base+routes.login[1]}]);
  await assert.rejects(cloud.navigate({action:'selectPane',id:4}),/无法选择/);
  await assert.rejects(cloud.navigate({action:'closeExtraPanes'}),/手动核对/);
});

test('WO-22 encoded Chinese URL keeps the background paper through locate, link, read, submit and fetchImage',async t=>{
  const site=require('./fixture.cjs').site();
  site.config.synthetic=true;
  site.location.href=paperPage;
  const prefix='('+require('../../engine/platform.cjs').onPaper+')(';
  const prompts=[],read=[];
  const {home,cloud,calls,change,events,matches}=androidCloud(t,b=>{
    if(b.id===1)return [['统考','数学','2026-12-21','阅卷中']];
    if(b.script.includes('function dismissFullscreenPrompt')){
      prompts.push(b.url);return true;
    }
    const args=JSON.parse('['+b.script.slice(prefix.length,-1)+']');
    read.push([b.id,b.url,args[0]]);
    return site.call(...args);
  });
  const main={id:1,active:true,visit:1,url:taskPage},paper={id:2,visit:2,url:paperPage};
  change([main,paper]);
  for(let i=0;i<100&&!matches.length;i++)await new Promise(resolve=>setTimeout(resolve,3));
  assert.equal(matches.length,1);
  assert.equal(cloud.state().paper.question,'18');
  assert.equal(cloud.state().tasks[0][0],'统考');
  assert.deepEqual(prompts,[site.location.href]);
  assert.ok(!calls.some(b=>b.key==='work'));
  await cloud.portal('link');
  assert.deepEqual(events.at(-1),{type:'capture',data:'default'});
  change([main,paper],false);
  const controller=require('./fixture.cjs').controllerFixture(home,{cloud});
  t.after(()=>controller.close());
  const linked=await controller.call('capture',{profileId:'default'});
  assert.equal(linked.job.question,'18');
  assert.equal(linked.binding,matches[0].binding);
  assert.equal(linked.cloudProfileId,'default');
  const lock=await cloud.lock({...matches[0],job:linked.job,cloudProfileId:linked.cloudProfileId});
  change([main,{...paper,url:site.location.href}],false);
  const {checksum}=await lock.page('info');
  const {rows:[{id,fingerprint,pngs}],lease,expiresAt}=await lock.page('read',{n:1,checksum,timing:require('../../engine/timing.cjs').timing(1)});
  await lock.page('submit',{lease,start:0,deadline:expiresAt,plan:[{id,fingerprint,score:9}]});
  assert.equal(site.marks[0].score,9);
  assert.deepEqual((await lock.page('fetchImage',{id})).pngs,pngs);
  assert.ok(read.every(([id,url])=>id===2&&url===site.location.href));
  assert.equal(prompts.length,1);
  change([main,{...paper,url:paperPage+'1'}],false);
  await assert.rejects(lock.verify(),/页面已切换/);
});

test('WO-22 Android viewport, history, document guards and hidden frame retain nonzero geometry',()=>{
  const cloud=kotlin('CloudWebViewManager'),activity=kotlin('MainActivity');
  assert.match(activity,/work\.settings\.apply \{[^}]*useWideViewPort = true\s+loadWithOverviewMode = false\s+textZoom = 100/);
  assert.match(activity,/cloud\.isShown\(\) -> \{\s*if \(cloud\.canGoBack\(\)\) cloud\.goBack\(\) else hideCloud\(\)/);
  assert.match(activity,/bar\.visibility = if \(running && formal && !visible\)/);
  assert.match(activity,/pages\.addView\(platform, -1, -1\)/);
  assert.doesNotMatch(cloud,/frame\.visibility = .*GONE|== sequences\[owner\]/);
  assert.match(cloud,/work\.bringToFront\(\)/);
  assert.match(cloud,/seq >= \(lastLayoutSeq\[owner\] \?: 0\)/);
  assert.match(cloud,/width > 0 && height > 0/);
  assert.match(cloud,/viewportMode == "zoom"\) 760 else 1120/);
  assert.match(cloud,/width \/ frame.resources.displayMetrics.density \/ desktopWidth/);
  assert.match(cloud,/width=device-width,initial-scale=1,user-scalable=yes/);
  assert.match(cloud,/width=\$desktopWidth,initial-scale=\$scale,user-scalable=yes/);
  const history=cloud.slice(cloud.indexOf('override fun doUpdateVisitedHistory'),cloud.indexOf('override fun onReceivedError'));
  assert.equal(history.match(/tab.loading = false/g).length,2);
  assert.equal(history.match(/applyViewport\(tab\)/g).length,2);
  assert.doesNotMatch(history,/finished\.substringBefore/);
  assert.match(cloud,/sameDocumentUrl\(tab.web.url, tab.url\).*sameDocumentUrl\(tab.url, body.getString/);
  const guards=cloud.slice(cloud.indexOf('const documentUrl ='),cloud.indexOf('if (!sameDocumentUrl(location.href'));
  const same=require('node:vm').runInNewContext(guards+';sameDocumentUrl');
  assert.ok(same(paperPage,encodeURI(paperPage)));
  assert.ok(same(paperPage,encodeURI(paperPage).replace(/%../g,s=>s.toLowerCase())));
  for(const other of [paperPage.replace('www.','other.'),paperPage+'1',paperPage.replace('#/','#/report'),
    paperPage.replace('readoverhomework','login'),paperPage.replace('&','%26')])assert.equal(same(paperPage,other),false);
});

if(process.env.GRADE_TEST_WITH_PAGE)test('WO-22 narrow portal reserves safe areas, switches scale and links without a second dialog',async()=>{
  await require(process.env.GRADE_TEST_WITH_PAGE)(async page=>{
    const errors=await require('./review-ui.cjs').reviewFixture(page,360,760);
    await page.waitForSelector('#bar .brand');
    const js=src=>page.evaluate(src);
    await js(`env.platform='android';document.body.classList.remove('mac');
      state.active=null;state.cloud={profileId:'default',connected:true};state.page='home';render(true);
      document.documentElement.style.setProperty('--sat','33px');
      document.documentElement.style.setProperty('--sab','21px');
      window.sent=[];window.portalRoute=(key,b)=>sent.push({key,b});
      window.portalData={profileId:'default',visible:true,ready:true,revision:2,active:'paper',canBack:true,canForward:true,
        tabs:[{id:1,title:'阅卷任务'},{id:2,title:'题块评阅',active:true}]};
      integratedCloud.update(portalData)`);
    assert.match(await page.innerText('.cloud-confirm'),/正在读取/);
    await js(`onDeskEvent({type:'online',data:{...state.cloud,paper:{binding:'new',question:'18',maxScore:10,total:50,count:8}}})`);
    assert.equal(await js('modal.open'),false);
    assert.match(await page.innerText('.cloud-confirm'),/已识别第 18 题\s*满分 10 分 · 剩余 42 份\s*一键关联并开评/);
    for(const width of [320,360,390,820]){
      await page.setViewportSize({width,height:width===820?390:740});
      assert.ok(await js(`getComputedStyle(dock).display==='none'&&$('.portal-tabs').hidden&&
        $('.platform-bar').getBoundingClientRect().top===33&&$('.platform-bar').offsetHeight===44&&
        $('#remote-slot').offsetWidth===innerWidth&&$('#remote-slot').offsetHeight>150&&
        $('#remote-slot').getBoundingClientRect().bottom<=$('.cloud-confirm').getBoundingClientRect().top&&
        $('.cloud-confirm').getBoundingClientRect().bottom===innerHeight-21&&
        ['#embedded','.platform-bar','.cloud-confirm'].every(s=>$(s).scrollWidth<=$(s).clientWidth+1)`));
    }
    await page.click('.cloud-pages');
    await page.click('.portal-tabs [data-cmd="portal:select:1"]');
    assert.equal(await js('sent.find(x=>x.key==="select").b.id'),1);
    await page.click('.cloud-scale');
    assert.equal(await js('sent.find(x=>x.key==="viewportMode").b.mode'),'zoom');
    await js(`integratedCloud.update({...portalData,viewportMode:'zoom',canBack:false,canForward:false})`);
    assert.equal(await page.innerText('.cloud-scale'),'整页');
    assert.equal(await page.locator('#embedded [data-cmd="portal:back"],#embedded [data-cmd="portal:forward"]').count(),0);
    await page.click('.cloud-confirm button');
    assert.ok(await js('sent.some(x=>x.key==="link")'));
    await page.setViewportSize({width:1280,height:800});
    await page.waitForSelector('.platform-bar .brand');
    assert.ok(await js(`!$('.cloud-confirm')&&!$('.cloud-scale')&&dock.offsetHeight>0&&
      !$('.portal-tabs').hidden&&$('#embedded').getBoundingClientRect().bottom===dock.getBoundingClientRect().top`));
    await page.setViewportSize({width:360,height:740});
    await js('integratedCloud.update({...portalData,visible:false})');
    assert.ok(await js('dock.offsetHeight>0&&!stage.inert'));
    assert.deepEqual(errors,[]);
  });
});

if(process.env.GRADE_TEST_WITH_PAGE)test('WO-22 card extraction in rendered HTML ignores hidden clones and visible skeletons',async()=>{
  await require(process.env.GRADE_TEST_WITH_PAGE)(async page=>{
    await page.setContent(`<ul class="zjks-ul"><li><div class="zjks-ul-a">高一上学期<br>期中考试<span class="ivu-tag">校内</span></div>
      <span>进行中</span><p>考试科目：语文</p><p>考试日期：2026-5-2 -- 2026-5-4</p><button>进入阅卷</button></li>
      <li hidden>隐藏考试 考试科目：数学 考试日期：2026-01-02</li></ul>
      <div class="yj-item-s"><div class="yj-item-sn">高二期末</div><span>未完成</span>
      <p>考试科目：数学<span class="ivu-tag">校考</span></p><p>考试日期：2026年05月02日至2026年05月04日</p></div>
      <section class="zjks-ul">最近考试<li>月考<p>考试科目：物理</p>考试日期：2026-05-12</li></section>
      <article style="opacity:0">旧卡片<p>考试科目：数学</p>考试日期：2026-05-01</article>`);
    assert.deepEqual(await page.evaluate(visibleRows),[
      ['高一上学期期中考试','语文','2026-5-2 -- 2026-5-4','进行中'],
      ['高二期末','数学','2026年05月02日至2026年05月04日','未完成'],
      ['月考','物理','2026-05-12','查看任务']
    ]);
    const locate=require('../cloud-core.cjs').bringTaskIntoView;
    assert.ok(await page.evaluate('('+locate+')("高一上学期期中考试",true)'));
    await page.setContent('<div class="ivu-spin">…</div><p>暂无任务</p>');
    assert.deepEqual(await page.evaluate(visibleRows),[]);
    await page.evaluate(()=>document.querySelector('.ivu-spin').hidden=true);
    assert.equal(await page.evaluate(visibleRows),'empty');
  });
});

if(process.env.GRADE_TEST_WITH_PAGE)test('WO-22 WebView injection switches a device-width page between 1120, 760 and login',async()=>{
  const source=kotlin('CloudWebViewManager');
  const injection=source.match(/private fun applyViewport[\s\S]+?view.evaluateJavascript\("""([\s\S]+?)"""\.trimIndent/)[1]
    .replace('${JSONObject.quote(style)}',"'body{margin:0}'");
  await require(process.env.GRADE_TEST_WITH_PAGE)(async page=>{
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:360,height:680,deviceScaleFactor:3,mobile:true});
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><div style="width:1120px">模拟任务页</div>');
    for(const width of [1120,760,1120,360]){
      const content='width='+(width===360?'device-width':width)+',initial-scale='+360/width+',user-scalable=yes';
      await page.evaluate(injection.replace('$viewport',content));
      await page.waitForFunction(w=>Math.abs(visualViewport.width-w)<1,width,{timeout:2500});
      assert.equal(await page.locator('meta[name=viewport]').count(),1);
      assert.equal(await page.locator('#grading-cloud-theme').count(),1);
      assert.ok(Math.abs(await page.evaluate(()=>visualViewport.scale)-360/width)<0.001);
    }
  });
});
