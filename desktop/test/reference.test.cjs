'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {zipSync,strToU8}=require('fflate');
const {parseReference,pageNumbers}=require('../reference.cjs');
const {buildRequest,validateDraft,generate,fingerprint}=require('../rubric-agent.cjs');
const {samplePdf}=require('./pdf-fixture.cjs');
const {site}=require('./fixture.cjs');
const ws=require('../workspace.cjs');

const answerText='配方求顶点 4 分。给出两个根累计 10 分。';
const input={mode:'original',question:{text:'第 18 题，求顶点与零点。',images:[]},answer:{text:answerText,images:[]}};
const result={question:'18',maxScore:10,prompt:'求顶点与零点。',answer:'顶点 (2, −1)，零点 1 与 3。',criteria:[
  {key:'顶点',rule:'配方求出顶点',points:4,source:'A0',quote:'配方求顶点 4 分'},
  {key:'零点',rule:'写出两个根',points:6,source:'A0',quote:'给出两个根累计 10 分',cumulative:true}
]};
async function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'grade-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const pv=await site().call('preview');
  const dir=ws.init(root,'istudyway',pv);
  const {job}=ws.metaFor(dir);
  const {manifest}=buildRequest(job,input,root,'doubao');
  return {root,dir,job,manifest,validate:(value,mode='original')=>validateDraft(dir,job,mode,manifest,value)};
}
test('PDF selection is bounded, inclusive, ordered and deduplicated',async()=>{
  assert.deepEqual(pageNumbers('4，2-3,3',5),[2,3,4]);
  for(const range of ['0','6','2-1','3,','1,99','-1','?'])assert.throws(()=>pageNumbers(range,5));
  assert.throws(()=>pageNumbers('',13),/12 页/);
  const res=await parseReference({ext:'pdf',range:'2',base64:samplePdf()});
  assert.equal(res.total,2);assert.equal(res.images.length,1);
  assert.equal(res.images[0].label,'第 2 页');
  assert.match(res.images[0].src,/^data:image\/png;base64,iVBOR/);
  await assert.rejects(parseReference({ext:'pdf',base64:'YWJj'}),/PDF/);
});
test('DOCX preserves text, common equations and in-document images only',async()=>{
  const xml=`<w:document xmlns:w="urn:w" xmlns:a="urn:a" xmlns:m="urn:m" xmlns:r="urn:r"><w:body>
    <w:p><w:r><w:t>第18题</w:t></w:r><m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></w:p>
    <w:p><w:r><w:t>答案</w:t></w:r><a:blip r:embed="r1"/></w:p></w:body></w:document>`;
  const pic=fs.readFileSync(path.join(__dirname,'../sample/P01.png'));
  const packet=(doc=xml,rel='media/s.png')=>({ext:'docx',base64:Buffer.from(zipSync({
    'word/document.xml':strToU8(doc),'word/media/s.png':pic,'word/media/unrelated.png':pic,
    'word/_rels/document.xml.rels':strToU8('<Relationships><Relationship Id="r1" Target="'+rel+'"/></Relationships>')
  })).toString('base64')});
  const parsed=await parseReference(packet());
  assert.match(parsed.text,/第18题/);assert.ok(parsed.text.includes('\\frac{1}{2}'));assert.match(parsed.text,/答案/);
  assert.equal(parsed.images.length,1);
  await assert.rejects(parseReference(packet(xml,'https://example.org/s.png')),/插图/);
  await assert.rejects(parseReference(packet('<!DOCTYPE x>'+xml)),/外部/);
});
test('Original-score extraction preserves cumulative scores and keeps the saved job intact',async t=>{
  const {validate,dir,job}=await setup(t);
  const v=validate(result);
  assert.equal(v.job.criteria[1].points,6);
  assert.equal(v.evidence[1].cumulative,true);
  assert.equal(v.job.source,'istudyway');
  assert.ok(!('quote' in v.job.criteria[0]));
  assert.deepEqual(ws.metaFor(dir).job,job);
  assert.equal(fs.existsSync(path.join(dir,'job.json')),false);
  assert.equal(ws.papers(dir).length,0);
});
test('Unsupported original points, missing source, repeated evidence and cross-role quotations fail closed',async t=>{
  const {validate}=await setup(t);
  for(const change of [{source:'Q0'},{source:'A1'},{quote:'编造的 4 分'},{quote:'给出两个根累计 10 分'},{quote:''}]){
    const raw=structuredClone(result);Object.assign(raw.criteria[0],change);
    assert.throws(()=>validate(raw));
  }
  assert.throws(()=>validate({error:'没有原分值，请改用拟定'}),/原分值/);
  const noProof=structuredClone(result);
  noProof.criteria.forEach(item=>{delete item.quote;delete item.source;});
  assert.equal(validate(noProof,'draft').evidence.length,0);
  assert.throws(()=>validate(noProof,'original'));
});
test('Question, scoring step, total, keys and answers must be consistent, and the service cannot choose the exam',async t=>{
  const {validate}=await setup(t);
  for(const change of [{question:'19'},{maxScore:12},{criteria:[]},{answer:''},{prompt:'  '}]){
    assert.throws(()=>validate({...result,...change},'draft'));
  }
  for(const change of [{points:5},{points:4.5},{points:0},{points:'4'},{key:'零点'},{rule:''}]){
    const raw=structuredClone(result);Object.assign(raw.criteria[0],change);
    assert.throws(()=>validate(raw,'draft'));
  }
  const raw=structuredClone(result);raw.criteria[0].points=4.5;raw.criteria[1].points=5.5;
  assert.throws(()=>validate(raw,'draft'));
  const v=validate({...result,exam:'错误的考试',block:'其他题块',source:'local',step:0.5},'draft');
  assert.equal(v.job.exam,'测试学期');assert.equal(v.job.block,'18');assert.equal(v.job.step,1);
});
test('Empty references, stale settings and cancellation never create an active rubric',async t=>{
  const {root,job,dir}=await setup(t);
  assert.throws(()=>buildRequest(job,{...input,answer:{text:' ',images:[]}},root,'doubao'),/答案/);
  assert.throws(()=>buildRequest(job,{...input,question:{text:'x'.repeat(25000),images:[]}},root,'doubao'),/文字太长/);
  const prev=ws.metaFor(dir);
  const now=ws.update(dir,{settings:{...ws.defaults,engine:'codebuddy',model:'DeepSeek V4.1 Flash',effort:'high'}});
  const signal=AbortSignal.abort();
  await assert.rejects(generate({dir,input,stamp:fingerprint(prev)},signal),/有变化/);
  await assert.rejects(generate({dir,input,stamp:fingerprint(now)},signal),/已取消/);
  assert.deepEqual(ws.metaFor(dir).job,job);
  assert.ok(!fs.existsSync(path.join(dir,'job.json')));
});
test('In-memory reuse is scoped to paper, teacher and school',async()=>{
  const s=site(),a=await s.call('preview');
  s.owner.fkMarkingBlockId='different';
  s.state.blockList[0].markingBlockId='different';
  const b=await s.call('preview');
  assert.notEqual(a.binding,b.binding);assert.equal(a.examKey,b.examKey);
  s.owner.fkMarkingTeacherId='another';
  assert.notEqual(a.examKey,(await s.call('preview')).examKey);
  s.owner.fkMarkingTeacherId='teacher';s.owner.fkSchoolId='another';
  assert.notEqual(a.examKey,(await s.call('preview')).examKey);
});
