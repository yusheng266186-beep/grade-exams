'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createController}=require('../controller.cjs');
const {startAcpLogin}=require('../codebuddy-acp-login.cjs');
const {accountStore}=require('../cloud-account.cjs');
const ws=require('../workspace.cjs');
const authUrl='https://copilot.tencent.com/login?state=test&platform=cli&version=2.191.3';

// Run an offline JS stand-in via a real pipe, separately from the host Node binary.
function fixture(t,reply){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wo16-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:3}));
  const runtimeDir=path.join(home,'runtime'),bin=path.join(runtimeDir,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy');
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  fs.writeFileSync(bin,`
    const assert=require('node:assert/strict');
    assert.equal(process.argv[2],'--acp');
    const send=msg=>console.log(JSON.stringify({jsonrpc:'2.0',...msg}));
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line);
      if(id===1){
        assert.equal(method,'initialize');
        assert.equal(params.protocolVersion,1);
        return send({id,result:{protocolVersion:1}});
      }
      ${reply}
    });
  `);
  return {cwd:home,userData:home,temp:home,nodeBin:process.execPath,runtimeDir,catalogFile:path.join(home,'catalog.json')};
}
const capabilities={resident:false,folder:false,drop:false,directory:false,tray:false};
function android(paths,send=()=>{}){
  let secret;
  const storage={
    getSelectedStorageBackend:()=>'keystore',isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async value=>{secret=value;return Buffer.from('opaque');},
    decryptStringAsync:async bytes=>{assert.equal(bytes.toString(),'opaque');return {result:secret};}
  };
  const vault=accountStore(paths.userData,storage);
  const cloud={saveAccount:({account,password})=>vault.save(account,password),forgetAccount:()=>vault.forget()};
  const host={paths,cloud,storage,dialogs:{},power:{start(){return 3;},stop(id){assert.equal(id,3);}},
    ui:{platform:'android',capabilities,send}};
  return {vault,...createController(host)};
}

test('WO-16 Android host refreshes only installed services without authentication and uses injected storage',async t=>{
  const paths=fixture(t,`
    assert.equal(method,'session/new');
    send({id,result:{models:{availableModels:[{modelId:'offline',name:'离线模型'}]}}});
  `);
  const {call,vault}=android(paths);
  const init=await call('init');
  assert.equal(init.platform,'android');
  assert.deepEqual(init.components,{node:true,codebuddy:true,doubao:false});
  assert.deepEqual(init.capabilities,capabilities);
  assert.deepEqual(Object.keys(init.models),['codebuddy']);
  const refreshed=await call('refreshModels');
  assert.deepEqual(refreshed.results.map(r=>[r.engine,r.ok]),[['codebuddy',true]]);
  assert.deepEqual(refreshed.models.codebuddy,['离线模型']);
  assert.deepEqual(Object.keys(refreshed.modelCatalog),['codebuddy']);
  assert.ok(fs.existsSync(paths.catalogFile));
  await call('saveCloudAccount',{account:'teacher',password:'test-password'});
  assert.equal(fs.readFileSync(path.join(paths.userData,'cloud-account.bin'),'utf8'),'opaque');
  assert.deepEqual(await vault.load(),{account:'teacher',password:'test-password'});
  await call('forgetCloudAccount');
  assert.equal(await vault.load(),null);
  const prompt=require('../assistant.cjs').instructions({...init,question:'如何选择模型？'});
  assert.match(prompt,/codebuddy/);
  assert.doesNotMatch(prompt,/doubao|豆包|打开作业目录|导入答卷文件夹/);
});

test('WO-16 pause during grading verifies the first batch, releases the worker and leaves the next batch unread',{timeout:15000},async t=>{
  const paths=fixture(t,'');
  const done=Promise.withResolvers(),stages=[];
  let pause;
  const {call,status}=android(paths,(type,data)=>{
    if(type==='finished')done.resolve(data);
    if(type!=='activity')return;
    stages.push(data.stage);
    if(data.stage.includes('两次独立评分'))pause??=call('pauseAfterBatch');
  });
  const {id,job,settings}=await call('create',{kind:'demo'}),mode='full';
  const review=await call('review',{id,job,settings,mode});
  await call('start',{id,mode,ok:true,review});
  const result=await done.promise;
  await pause;
  assert.ok(result.ok&&result.paused,JSON.stringify(result));
  assert.ok(stages.some(s=>s.includes('核对成绩')));
  assert.equal(stages.filter(s=>s.includes('读取答卷')).length,1);
  assert.equal(status().active,null);
  const x=await call('get',{id});
  assert.equal(x.count,settings.batch);
  assert.equal(x.checked,settings.batch);
  assert.equal(x.pendingCount,0);
  assert.ok(x.count<x.total);
});

test('WO-16 a Doubao job retains marks, comments and images after import and service change',async t=>{
  const paths=fixture(t,''),file=path.join(paths.cwd,'job.autograde.zip');
  const dir=ws.init(path.join(paths.cwd,'old'),'local');
  const settings={...ws.defaults,engine:'doubao',model:'DeepSeek V4.1 Flash',effort:'high'};
  ws.saveJob(dir,require('../demo.cjs').rubric,settings,true);
  const paper=path.join(__dirname,'../sample/P01.png');
  await ws.addPapers(dir,[paper]);
  const records=path.join(dir,'records');
  const source=require('../../engine/local-source.cjs')(records,ws.metaFor(dir).job);
  const {scope,binding,checksum}=await source.page('info');
  const {lease,rows:[row]}=await source.page('read',{n:1,checksum});
  const plan=[{id:row.id,fingerprint:row.fingerprint,score:9,sha:require('../../engine/policy.cjs').hash(fs.readFileSync(paper))}];
  await source.page('submit',{lease,plan,start:0,deadline:Date.now()+10000});
  ws.update(dir,{sealed:true,progress:{count:1,total:1}});
  const originals=path.join(records,scope+'-originals');
  ws.mkdir(originals);
  fs.copyFileSync(paper,path.join(originals,plan[0].sha+'.png'));
  const rating={points:[5,4],total:9,note:'第二问漏解'};
  require('../../engine/records.cjs').save(path.join(dir,'records',scope+'.json'),[
    {...settings,binding,state:'已核对',start:0,plan,result:[{a:rating,b:rating}]}
  ]);
  require('../archive.cjs').exportJob(dir,file);
  const {id}=require('../archive.cjs').importJob(file,path.join(paths.userData,'jobs'));
  const {call}=android(paths),x=await call('get',{id});
  assert.equal(x.settings.engine,'doubao');
  assert.equal(x.rows[0].score,9);
  assert.equal(x.rows[0].result.a.note,rating.note);
  assert.deepEqual(await call('image',{id,row:x.rows[0]}),['data:image/png;base64,'+fs.readFileSync(paper,'base64')]);
  const changed=await call('save',{id,job:x.job,settings:{...x.settings,engine:'codebuddy'},final:true});
  assert.equal(changed.settings.engine,'codebuddy');
  assert.deepEqual(changed.rows,x.rows);
});

function login(t,url,reply,onAuthUrl){
  const paths=fixture(t,`
    assert.equal(method,'authenticate');
    assert.deepEqual(params,{methodId:'internal'});
    send({method:'_codebuddy.ai/authUrl',params:{authUrl:${JSON.stringify(url)}}});
    ${reply}
  `);
  const task=startAcpLogin({...paths,onAuthUrl});
  t.after(task.cancel);
  return task;
}
test('WO-16 ACP delivers the domestic URL and waits for the authenticate response',async t=>{
  const urls=[];
  const task=login(t,authUrl,'send({id,result:{}});',url=>urls.push(url));
  assert.deepEqual(await task.result,{ok:true});
  assert.deepEqual(urls,[authUrl]);
  const denied=login(t,authUrl,"send({id,error:{code:-1,message:'denied'}});",()=>{});
  await assert.rejects(denied.result,/登录失败/);
});
test('WO-16 ACP rejects lookalike domains before calling the host',async t=>{
  const urls=[];
  const task=login(t,authUrl.replace('.com/','.com.example.org/'),'send({id,result:{}});',url=>urls.push(url));
  await assert.rejects(task.result,/地址无效/);
  assert.deepEqual(urls,[]);
});
test('WO-16 ACP cancellation closes a pending login and is idempotent',{timeout:5000},async t=>{
  const ready=Promise.withResolvers();
  const task=login(t,authUrl,'setInterval(()=>{},1000);',ready.resolve);
  assert.equal(await ready.promise,authUrl);
  task.cancel();task.cancel();
  await assert.rejects(task.result,/取消/);
});

test('WO-16 the renderer defaults to the installed service without restoring unavailable settings',async t=>{
  const init=await android(fixture(t,'')).call('init');
  const vm=require('node:vm'),noop=()=>{};
  const ui=vm.createContext({init,icons:{},scoring:require('../../engine/scoring.js'),advice:require('../ui/advice.js'),
    document:{querySelector:()=>({addEventListener:noop}),addEventListener:noop},
    ResizeObserver:class{observe(){}},setInterval:noop,desk:{call:()=>new Promise(()=>{})}});
  for(const name of ['guide','accounts','app']){
    const file=path.join(__dirname,'../ui',name+'.js');
    vm.runInContext(fs.readFileSync(file,'utf8'),ui,{filename:file});
  }
  const html=vm.runInContext(`
    env=init;
    const previous={engine:'doubao',model:'DeepSeek V4.1 Flash',effort:'high'};
    state.d={kind:'local',settings:previous,lastService:previous,checked:1};
    defaultService();
    serviceConfig()+guide.allModels()+accountsUI.cards(true)+residentOption()+btn('folder:records','目录')+btn('directory','导入')
  `,ui);
  assert.match(html,/auth:codebuddy/);
  assert.doesNotMatch(html,/doubao|豆包|restoreService|resident|folder:|directory/);
  assert.equal(vm.runInContext('C().engine',ui),'codebuddy');
  assert.equal(vm.runInContext('state.d.lastService.engine',ui),'doubao');
  assert.equal(vm.runInContext('state.dirty',ui),false);
});

test('WO-20 Android storage preserves both backend tags and reads legacy binary accounts',async t=>{
  const {storageFor}=require('../../android/host/android-host.cjs');
  const {userData}=fixture(t,''),file=path.join(userData,'cloud-account.bin');
  const account='模拟教师',password='example';
  const old=Buffer.from([0xff,1,3,0,0x88]),legacy=old.toString('base64');
  const data=new Map([[legacy,JSON.stringify({version:1,origin:'https://www.istudyway.com.cn',account,password})]]);
  fs.writeFileSync(file,old);
  let backend;
  const storage=storageFor(async(op,body)=>{
    if(op==='vault.available')return true;
    if(op==='vault.decrypt')return data.get(body.cipher);
    assert.equal(op,'vault.encrypt');
    const encoded=backend+'AQIDBA==';
    data.set(encoded,body.text);
    return encoded;
  });
  const load=()=>accountStore(userData,storage).load();
  assert.deepEqual(await load(),{account,password});
  for(backend of ['ks1:','fs1:','ks1:']){
    await accountStore(userData,storage).save(account,password+backend);
    assert.equal(fs.readFileSync(file,'utf8'),backend+'AQIDBA==');
    assert.deepEqual(await load(),{account,password:password+backend});
  }
  const vault=fs.readFileSync(path.join(__dirname,'../../android/app/src/main/java/cn/yusheng/autograding/KeystoreVault.kt'),'utf8');
  assert.match(vault,/generate\(256\)[\s\S]*generate\(128\)/);
  assert.match(vault,/UnrecoverableKeyException[\s\S]*deleteEntry\(alias\)/);
  assert.match(vault,/Os\.chmod\(tmp\.absolutePath, 0b110_000_000\)/);
  assert.match(vault,/ByteArray\(32\).*SecureRandom/);
  assert.match(vault,/fun available\(\)[\s\S]*encrypt\("probe"\)/);
  assert.match(vault,/check\(unseal\(key, encoded\) == text\)/);
  assert.doesNotMatch(vault,/by lazy|e\.message/);
});

test('WO-20 both account stores surface only known error codes and keep previous ciphertext',async t=>{
  const {userData}=fixture(t,'');
  const makeBuddy=require('../codebuddy-accounts.cjs').accountStore;
  const entry={name:'模拟',apiKey:'ck_private_test',environment:'internal'};
  let error;
  const storage={isAsyncEncryptionAvailable:()=>true,
    encryptStringAsync(){if(error)throw error;return Buffer.from('opaque');},
    decryptStringAsync(){throw error;}};
  const cloud=accountStore(userData,storage),buddy=makeBuddy(userData,storage);
  const save=()=>cloud.save('private-user','private-value');
  await save();await buddy.change('save',entry);
  for(const [fault,reason] of [
    [Object.assign(Error('private-user private-value ck_private_test'),{code:'EACCES'}),'EACCES'],
    [Error('VAULT_IO'),'VAULT_IO'],
    [Object.assign(Error('ck_private_test'),{code:'private-value'}),'存储操作失败']
  ]){
    error=fault;
    const safe=e=>/加密存储|无法解锁/.test(e.message)&&e.message.includes(reason)&&!/private|ck_/.test(e.message);
    await assert.rejects(save(),safe);
    await assert.rejects(cloud.load(),safe);
    await assert.rejects(buddy.change('save',entry),safe);
    const locked=makeBuddy(userData,storage);
    await assert.rejects(locked.load(),safe);
    assert.deepEqual(locked.view(),{locked:true,profiles:[],active:null});
    await assert.rejects(locked.change('save',entry),safe);
    for(const file of ['cloud-account.bin','codebuddy-accounts.bin'])assert.equal(fs.readFileSync(path.join(userData,file),'utf8'),'opaque');
  }
  storage.getSelectedStorageBackend=()=> 'basic_text';
  await assert.rejects(save(),/VAULT_UNAVAILABLE/);
  await assert.rejects(buddy.change('save',entry),/VAULT_UNAVAILABLE/);
});
