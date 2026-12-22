'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {zipSync,unzipSync}=require('fflate');
const {PNG}=require('pngjs');
const {exportJob,inspectArchive,importJob,promoteJob}=require('../archive.cjs');
const ws=require('../workspace.cjs');
const {hash,identity,load,confirm}=require('../../engine/policy.cjs');
const {save,keyOf}=require('../../engine/records.cjs');
const {run}=require('../../engine/runner.cjs');
const {execute}=require('../worker.cjs');
const {rubric}=require('../demo.cjs');
const settings={...ws.defaults,engine:'codebuddy',model:'DeepSeek V4.1 Flash',effort:'high',limit:'until',quantity:75};
const scope=hash('题块'),binding=hash('乔老师');
const png=i=>PNG.sync.write({width:8,height:8,data:Buffer.alloc(256,i)});
const dataURL=b=>'data:image/png;base64,'+b.toString('base64');
function fixture(t,local=false){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wo13-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const kind=local?'local':'istudyway',file=path.join(root,'中文作业.autograde.zip');
  const preview={scope,binding,question:'18',block:'18',maxScore:10,count:45,total:217};
  const dir=ws.init(root,kind,local?undefined:preview),job={...rubric,exam:'数学期末',source:kind};
  ws.saveJob(dir,job,settings,true);
  const base=path.join(dir,'records',scope);
  const target=path.join(root,'new');
  return {root,file,dir,target,preview,base,job};
}
test('WO-13 45 external + 30 dual assessments / 90 pages, verified migration resumes at 76',async t=>{
  const {dir,file,preview,target,base,job}=fixture(t);
  const marks=Array.from({length:45},(_,i)=>({id:hash('手批'+i),score:6}));
  const jobHash=identity(load(path.join(dir,'job.json')));
  const cliId=require('../../orchestrator/config.cjs').resolveModelCliId(settings.engine,settings.model);
  const pilot=require('../../engine/pilot.cjs').config({...settings,cliId});
  const info=()=>({...preview,marks,count:marks.length,checksum:keyOf(marks),jobHash,scoring:settings});
  const starts=[];
  async function page(op,arg){
    if(op==='info'||op==='history')return info();
    if(op==='discard')return;
    if(op==='read'){
      starts.push(marks.length+1);
      return {count:marks.length,time:arg.timing.lease,lease:'mock',rows:Array.from({length:arg.n},(_,i)=>{
        const number=marks.length+1+i;
        return {id:hash('卷'+number),pngs:[0,1,2].map(j=>dataURL(png((number-46)*3+j)))};
      })};
    }
    assert.equal(op,'submit');
    assert.equal(arg.start,marks.length);
    marks.push(...arg.plan.map(({id,score})=>({id,score})));
    return info();
  }
  const score=async(role,rows,signal,policy,opts)=>({
    attribution:{profileId:'private-account',authMode:'api'},
    papers:rows.map(({id,pngs})=>{
      const extra=opts.phase==='formal'&&pngs[0]===dataURL(png(0));
      const points=extra&&role==='A'?[5,5]:extra&&role==='B'?[4,3]:[4,4];
      return {id,status:'OK',points,total:points[0]+points[1],note:role+' 评语'};
    })
  });
  const stop=new AbortController().signal;
  const grade=(home,limit)=>run({dir:path.join(home,'records'),page,score,pilot,n:1,chunkSize:1,limit,stop,log:()=>{},
    until:ws.metaFor(home).settings.limit==='until'?75:undefined});
  await confirm(path.dirname(base),info(),{question:async prompt=>prompt.match(/确认 [a-f0-9]{8}/)[0]});
  await grade(dir,0);
  await grade(dir,Infinity);
  const ledger=ws.json(base+'.json');
  for(const b of ledger.filter(x=>x.state==='已核对')){
    b.revisions=[{plan:b.plan.map(x=>({...x,score:7})),result:[{a:{total:7,note:'旧评语'}}]}];
  }
  save(base+'.json',ledger);
  ws.update(dir,{progress:{count:75,total:217},cloudProfileId:'old-device',lastRun:{logs:['private-log'],error:'private-error'}});
  assert.ok(ws.snapshot(dir).pilot.canResume);
  assert.equal(ws.snapshot(dir).trials[0].result.a.profileId,'private-account');
  const manifest=exportJob(dir,file);
  assert.equal(manifest.checked,30);
  assert.equal(manifest.files.filter(x=>x.path.endsWith('.png')).length,90);
  const bytes=fs.readFileSync(file),zip=unzipSync(bytes);
  for(let i=0;bytes.readUInt32LE(i)===0x04034b50;){
    const begin=i+30,n=bytes.readUInt16LE(i+26),name=bytes.toString('utf8',begin,begin+n);
    assert.equal(bytes.readUInt16LE(i+8),name.endsWith('.png')?0:8);
    i=begin+n+bytes.readUInt16LE(i+28)+bytes.readUInt32LE(i+18);
  }
  for(const p in zip)if(p.endsWith('.json'))assert.doesNotMatch(Buffer.from(zip[p]).toString(),/private-|old-device|profileId|authMode/i);
  const imported=importJob(file,target,{preview:inspectArchive(file,target)});
  const dest=imported.dir,x=ws.snapshot(dest);
  assert.notEqual(x.id,manifest.originalId);
  assert.deepEqual([x.readOnly,x.cloudProfileId,x.checked,x.count,x.pilot.canResume],[false,null,30,75,true]);
  x.rows.forEach((r,i)=>{
    assert.deepEqual([r.result.a.note,r.result.b.note,r.revisions[0].result.a.note],['A 评语','B 评语','旧评语']);
    assert.equal(r.score,8);
    if(i===0)assert.equal(r.result.c.note,'C 评语');
    assert.deepEqual(ws.imageData(dest,r),[0,1,2].map(j=>dataURL(png(i*3+j))));
  });
  assert.throws(()=>ws.checkTask(dest,'full'),/核对/);
  assert.throws(()=>ws.matchProfile(dest,{scope,binding:hash('其他人')},'qiao'));
  ws.bindOnline(dest,info(),'qiao');
  starts.length=0;
  await execute({dir:dest,mode:'verify'},(_,v)=>page(v.op,v.arg),stop);
  assert.deepEqual(starts,[]);
  ws.saveJob(dest,job,{...settings,limit:'all'},true);
  ws.checkTask(dest,'once');
  await grade(dest,1);
  assert.deepEqual(starts,[76]);
  assert.equal(marks.length,76);
  assert.equal(ws.snapshot(dest).checked,31);
  assert.ok(marks.slice(0,45).every(r=>r.score===6));
});

test('WO-13 macOS → Windows → macOS, legacy and archived evidence stays in approved folders',t=>{
  const {dir,base,file,target,root}=fixture(t);
  const peerStats=ws.mergePeerStats(null,{currentIndex:0,blocks:[{type:1,markingBlockAttrId:'block',teachers:[
    {teacherName:'示例老师',isMe:true},{teacherName:'其他老师'}]}],summaries:[{groupAvg:6}]},undefined,Date.now());
  ws.update(dir,{peerStats,reviewedIds:['外部答卷']});
  for(const folder of ['records/audit-review','calibration','records/exchange','records/commander_logs'])ws.mkdir(path.join(dir,folder));
  for(const name of ['.active','exchange/request.json','commander_logs/debug.md',scope+'-eval-cache.json',scope+'-audit-eval-cache.json',scope+'-revision-eval-cache.json','cookie.bin','account.json','config.tmp'])
    fs.writeFileSync(path.join(dir,'records',name),'Cookie: forbidden');
  const names=['待复查一.png','待复查二.png'];
  const paths=names.map((name,i)=>{
    fs.writeFileSync(path.join(dir,'records/audit-review',name),png(i));
    return '/Users/老师/records/audit-review/'+name;
  });
  const row={id:'外部答卷',score:6,status:'一致',savedImage:paths[0],savedImages:paths};
  save(base+'-audit.json',{rows:[row]});
  save(base+'-audit-partial-45.json',{rows:[row]});
  save(base+'-revision-123-previous-audit.json',{rows:[row]});
  fs.writeFileSync(base+'-抽查.md','抽查报告');
  const cal='calibration/calibration-summary.json';
  fs.writeFileSync(path.join(dir,'calibration/cal-01-score6.png'),png(3));
  save(path.join(dir,cal),{samples:[{file:'C:\\Users\\Teacher\\calibration\\cal-01-score6.png'}]});
  assert.deepEqual(ws.imageData(dir,{calibrationIndex:0}),[dataURL(png(3))]);
  const manifest=exportJob(dir,file);
  assert.ok(!manifest.files.some(x=>/active|exchange|logs|cache|bin|account|tmp/.test(x.path)));
  assert.equal(ws.json(base+'-audit.json').rows[0].savedImage,paths[0]);
  const win=importJob(file,target).dir;
  const imported=ws.metaFor(win);
  assert.deepEqual(imported.peerStats.blocks[0].teachers.map(x=>x.teacherName),['本人','同组教师']);
  assert.deepEqual(imported.reviewedIds,['外部答卷']);
  const wf=path.join(win,'records',scope+'-audit.json');
  assert.equal(ws.json(wf).rows[0].savedImage,'records/audit-review/'+names[0]);
  const savedImages=names.map(n=>'D:\\old\\audit-review\\'+n);
  save(wf,{rows:[{...row,savedImage:savedImages[0],savedImages}]});
  const expected=names.map((_,i)=>dataURL(png(i)));
  assert.deepEqual(ws.imageData(win,row),expected);
  exportJob(win,file);
  const mac=importJob(file,path.join(root,'mac')).dir;
  assert.deepEqual(ws.imageData(mac,row),expected);
  assert.equal(ws.json(path.join(mac,cal)).samples[0].file,'calibration/cal-01-score6.png');
  for(const f of manifest.files.filter(x=>x.path.includes('audit')&&x.path.endsWith('.json')))
    assert.deepEqual(ws.json(path.join(mac,f.path)).rows[0].savedImages,names.map(n=>'records/audit-review/'+n));
  assert.deepEqual(ws.imageData(mac,{calibrationIndex:0}),[dataURL(png(3))]);
  save(wf,{rows:[{...row,savedImage:file,savedImages:[file]}]});
  assert.throws(()=>ws.imageData(win,row));
});
test('WO-13 local papers, labels, progress and local ledger survive reimport',async t=>{
  const {file,target,dir,root,job}=fixture(t,true);
  const paper=path.join(root,'匿名扫描页.png');
  fs.copyFileSync(path.join(__dirname,'../sample/P01.png'),paper);
  await ws.addPapers(dir,[paper]);
  const source=require('../../engine/local-source.cjs')(path.join(dir,'records'),job);
  const info=await source.page('history');
  save(path.join(dir,'records',info.scope+'-local.json'),{binding:info.binding,marks:[]});
  const m=exportJob(dir,file);
  assert.equal(m.binding,info.binding);
  const dest=importJob(file,target).dir;
  assert.equal(ws.snapshot(dest).files[0].label,'匿名扫描页.png');
  assert.equal(hash(fs.readFileSync(path.join(dest,'papers/P00001.png'))),hash(fs.readFileSync(paper)));
  assert.ok(fs.existsSync(path.join(dest,'records',info.scope+'-local.json')));
  assert.equal(inspectArchive(file,target).conflict,'identical');
});
test('WO-13 duplicate, differing content, promotion, original UUID collision and pending locks',async t=>{
  const {file,target,dir,base}=fixture(t);
  const original=ws.metaFor(dir).id;
  exportJob(dir,file);
  ws.mkdir(target);
  const occupied=path.join(target,original);
  fs.cpSync(dir,occupied,{recursive:true});
  assert.throws(()=>importJob(file,target),/相同/);
  ws.update(occupied,{binding:hash('other')});
  const first=importJob(file,target);
  assert.ok(first.id!==original&&!first.readOnly);
  const entry={state:'已发起待核',start:45,binding,plan:[{id:'1',score:7}]};
  save(base+'.json',[entry]);
  exportJob(dir,file);
  assert.equal(inspectArchive(file,target).conflict,'different');
  const copy=importJob(file,target);
  assert.ok(copy.readOnly&&copy.pendingCount===1);
  assert.ok(ws.csv(copy.dir,false,[ws.snapshot(copy.dir).waiting[0]]).includes('已发起待核'));
  assert.throws(()=>ws.saveJob(copy.dir,rubric,settings),/只读/);
  await assert.rejects(execute({dir:copy.dir,mode:'verify'}),/只读/);
  promoteJob(copy.dir);
  assert.ok(ws.snapshot(first.dir).readOnly&&!ws.snapshot(copy.dir).readOnly);
  assert.throws(()=>ws.checkTask(copy.dir,'full'),/核对/);
  ws.checkTask(copy.dir,'verify');
  entry.state='已核对';entry.plan[0].teacher={pending:true,old:7,score:9};
  save(base+'.json',[entry]);
  exportJob(dir,file);
  const third=importJob(file,path.join(target,'new'));
  assert.ok(third.teacherPending);
  await assert.rejects(execute({dir:third.dir,mode:'trial'}),/核对/);
  assert.equal(ws.metaFor(occupied).binding,hash('other'));
});
test('WO-13 unsafe ZIP entries, forged expansion, extra or missing files and forged hashes leave no remnants',t=>{
  const {file,target,dir}=fixture(t);
  exportJob(dir,file);
  const original=unzipSync(fs.readFileSync(file));
  const reject=(data,reason)=>{
    fs.writeFileSync(file,data);
    assert.throws(()=>importJob(file,target),reason);
    assert.deepEqual(fs.readdirSync(target),[]);
  };
  const empty=new Uint8Array();
  for(const p of ['../escape','/tmp/a','C:/a','a\\b','a\0b','//host/share','CON','a/prn.txt','NUL','LPT9.log','AUX','COM1','a:b'])
    reject(zipSync({[p]:empty}),/路径/);
  for(const pair of [['JOB.json','job.json'],['é','e\u0301']])reject(zipSync({[pair[0]]:empty,[pair[1]]:empty}),/重复/);
  for(const mode of [0xa1ff,0x4000,0x1000])reject(zipSync({link:[empty,{os:3,attrs:mode*65536}]}),/符号链接/);
  reject(zipSync({huge:new Uint8Array(2000000)}),/超限/);
  const forged=Buffer.from(zipSync({'manifest.json':Buffer.alloc(5000)}));
  const c=forged.readUInt32LE(forged.length-6);
  for(const n of [600*1024*1024,20]){
    forged.writeUInt32LE(n,22);forged.writeUInt32LE(n,c+24);
    reject(forged,/超限|larger than|校验/);
  }
  const {'job.json':job,...rest}=original;
  reject(zipSync(rest),/清单/);
  reject(zipSync({...original,'extra.txt':empty}),/清单/);
  reject(zipSync({...original,'job.json':Buffer.from('{}')}),/SHA-256/);
  const malicious=Buffer.from(JSON.stringify({...JSON.parse(Buffer.from(job)),answer:'Bearer synthetic'}));
  const manifest=JSON.parse(Buffer.from(original['manifest.json']));
  Object.assign(manifest.files.find(f=>f.path==='job.json'),{sha256:hash(malicious),bytes:malicious.length});
  reject(zipSync({...original,'job.json':malicious,'manifest.json':Buffer.from(JSON.stringify(manifest))}),/敏感/);
});
test('WO-13 sensitive JSON, Markdown and filenames block export before replacing an existing file',t=>{
  const {file,dir,base}=fixture(t);
  fs.writeFileSync(file,'unchanged');
  for(const value of ['sk-synthetic-test','sk-'+hash('test'),'ck-synthetic-test','Cookie: abc','密码=example','13800138000','Bearer secret']){
    save(base+'-audit.json',{rows:[],note:value});
    assert.throws(()=>exportJob(dir,file),/敏感/);
  }
  fs.unlinkSync(base+'-audit.json');
  fs.writeFileSync(base+'-抽查.md','Cookie: test');
  assert.throws(()=>exportJob(dir,file),/敏感/);
  fs.unlinkSync(base+'-抽查.md');
  ws.mkdir(path.join(dir,'records/audit-review'));
  fs.writeFileSync(path.join(dir,'records/audit-review/13800138000.png'),png(0));
  assert.throws(()=>exportJob(dir,file),/敏感/);
  assert.equal(fs.readFileSync(file,'utf8'),'unchanged');
});
test('WO-13 stage explicitly includes every runtime desktop module',()=>{
  const desktop=path.resolve(__dirname,'..');
  const source=fs.readFileSync(path.join(desktop,'build/pack.cjs'),'utf8');
  const stage=source.slice(source.indexOf('function stage()'),source.indexOf('function nsis('));
  for(const file of fs.readdirSync(desktop).filter(f=>f.endsWith('.cjs')))assert.ok(stage.includes("'"+file+"'"),file);
  assert.match(stage,/Object.keys\(pkg.dependencies\)/);
  assert.equal(require('../package.json').version,'3.5.2');
});

test('WO-13 main dispatcher previews before confirmation, blocks busy jobs and protects both sides of promotion',async t=>{
  const {root,dir,file}=fixture(t);
  const id=path.basename(dir),entry=require.resolve('../main.cjs');
  const local=require('node:module').createRequire(entry);
  const dialogs=[];
  let response=0;
  const dialog={
    showSaveDialog:(_,options)=>{dialogs.push(options);return {filePath:file};},
    showOpenDialog:()=>({filePaths:[file]}),
    showMessageBox:(_,options)=>{dialogs.push(options);return {response};}
  };
  const mocks={electron:{dialog,app:{requestSingleInstanceLock:()=>false,quit(){}}},'./cloud.cjs':{}};
  const source=fs.readFileSync(entry,'utf8')+`
    root=jobs;
    accounts={view:()=>({serviceRoute:'internal'})};
    return {call,busy:value=>{active=value;}};
  `;
  const ipc=require('node:vm').compileFunction(source,['require','__dirname','jobs'],{filename:entry})(
    name=>mocks[name]||local(name),path.dirname(entry),root);
  ipc.busy(true);
  for(const op of ['importJob','exportJob'])await assert.rejects(ipc.call(op,{id}),/任务/);
  assert.equal(dialogs.length,0);
  ipc.busy(false);
  assert.equal(await ipc.call('exportJob',{id}),file);
  assert.equal(dialogs.pop().defaultPath,'数学期末-18.autograde.zip');
  ws.update(dir,{progress:{count:46,total:217}});
  const before=fs.readdirSync(root);
  await ipc.call('importJob',{});
  assert.deepEqual(fs.readdirSync(root),before);
  assert.match(dialogs.pop().detail,/数学期末.*18 题[\s\S]*45 \/ 217[\s\S]*只读/);
  response=1;
  const copy=await ipc.call('importJob',{});
  assert.ok(copy.readOnly);
  await assert.rejects(ipc.call('start',{id:copy.id,mode:'full'}),/只读/);
  const main=await ipc.call('promoteJob',{id:copy.id});
  assert.ok(!main.readOnly&&main.needsVerification);
  await assert.rejects(ipc.call('start',{id,mode:'teacher'}),/只读/);
});
