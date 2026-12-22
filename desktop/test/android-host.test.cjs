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
  assert.equal((await call('androidDim')).value,true);
  assert.deepEqual(dim,{on:true});
  const {value:job}=await call('create',{kind:'local'});
  assert.ok(job.id);
  assert.equal((await call('export',{id:job.id,kind:'rubric'})).value,true);
  assert.deepEqual(exported,job.job);
  assert.ok(!fs.existsSync(out));
  const events=await request(host+'/api/events?token='+ready.token);
  assert.match(events.headers['content-type'],/text\/event-stream/);
  t.after(()=>events.destroy());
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
