'use strict';
// Deliberately isolated local walkthrough. No provider credentials, network or generated scores.
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');
const {save}=require('../engine/records.cjs');
const {hash}=require('../engine/policy.cjs');
const ws=require('./workspace.cjs');
const rubric={
  source:'local',exam:'函数与方程 · 体验样卷',question:'18',block:'18',maxScore:10,step:1,
  prompt:'已知 f(x) = x² − 4x + 3。求抛物线的顶点坐标，并解方程 f(x) = 0。',
  answer:'配方得 f(x) = (x − 2)² − 1，顶点为 (2, −1)。分解为 (x − 1)(x − 3)，零点为 1 和 3。',
  criteria:[{key:'配方与顶点',points:5,rule:'正确配方 3 分，顶点横、纵坐标各 1 分。'},{key:'求根',points:5,rule:'因式分解或等价推导 3 分，两根各 1 分。'}],
  notes:'两问独立计分。等价解法同分。'};
const catalog=[
  {a:[5,5],note:'配方、顶点与两根均正确。'},
  {a:[5,3],b:[5,4],note:'顶点正确，分解后仅写出一个根。'},
  {a:[5,0],b:[5,3],c:[5,3],note:'顶点正确，第二问分解后未写出两根。'},
  {a:[4,5],note:'纵坐标符号错误，求根步骤正确。'},
  {a:[0,0],note:'没有可评分的作答。'},
  {a:[3,5],note:'有配方过程，缺顶点坐标，两根正确。'},
  {a:[5,5],note:'配方正确，两根齐全。'},
  {a:[5,0],note:'顶点正确，未完成第二问。'}
];
const asset=i=>path.join(__dirname,'sample','P0'+(i+1)+'.png');
function create(root){
  const dir=ws.init(root,'demo');
  catalog.forEach((_,i)=>fs.copyFileSync(asset(i),path.join(dir,'papers',path.basename(asset(i)))));
  save(path.join(dir,'job.json'),rubric);
  ws.update(dir,{job:rubric,validated:true,settings:{...ws.defaults,batch:4,chunk:2,model:'预设示例',engine:'sample',effort:'fixed'}});
  return dir;
}
function scorer(dir) {
  const byImage=new Map(catalog.map((item,i)=>[hash(fs.readFileSync(asset(i))),item]));
  return async (role,rows,signal,policy)=>{
    ws.ensure(policy.source==='local' && policy.model==='预设示例','体验仅限内置样卷。');
    await wait(420,null,{signal});
    const audit=fs.existsSync(path.join(dir,'records',policy.scope+'-audit.json'));
    return {papers:rows.map(r=>{
      const sample=byImage.get(hash(Buffer.from(r.png.split(',')[1],'base64')));
      ws.ensure(sample,'体验作业只接受原装示例图。');
      const points=audit?sample.c||sample.b||sample.a:sample[role.toLowerCase()]||sample.a;
      return {id:r.id,points,total:points[0]+points[1],status:'OK',note:sample.note};
    })};
  };
}
module.exports={create,scorer,rubric};
