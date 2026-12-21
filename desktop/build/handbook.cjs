'use strict';
// Export the same ten steps as the application, using only synthetic UI screenshots.
const fs=require('node:fs'),path=require('node:path');
const {version}=require('../package.json');
const pages=require('../ui/guide.js');
const root=path.resolve(__dirname,'../..');
const photos={0:['guide','首次使用引导'],1:['remember-account','自愿开启本机加密保存'],2:['model-options','日常与复杂题的模型选择建议'],3:['materials','为选定的考试准备材料'],4:['review-draft','核对按原答案提取的评分细则'],5:['workbench','改批阅设置，看下批能领几份'],6:['rules','调整给分规则，用两个示例分数试算'],7:['approval','提交前确认题目、细则和份数'],8:['blind-review','在成绩与复核中逐份看原图，先隐藏评分'],9:['audit-rules','抽查比例与抽查给分规则'],10:['assistant','阅卷助手查看进度和试评建议'],11:['assistant-reader','按来源和序号查看试卷原图，勾选需要的页']};
const md=['# 自动阅卷 · 教师使用指南','桌面版 v'+version+'　·　[安装与账号](../desktop/README.md)　·　[下载最新版](https://github.com/yusheng266186-beep/grade-exams/releases/latest)',
  '首次启动会自动展示指南。以后可在「账号与设置 → 使用指南」重新打开。以下截图均使用合成考试和示例数据。'];
const sections=[];
const data=file=>'data:image/png;base64,'+fs.readFileSync(path.join(root,'docs/images',file+'.png')).toString('base64');
for(const [i,[name,title,,entries]] of pages.entries()){
  const n=String(i+1).padStart(2,'0');
  md.push('## '+n+'　'+title);
  const parts=[];
  for(const [h,t] of entries){md.push('**'+h+'**　'+t);parts.push('<h3>'+h+'</h3><p>'+t+'</p>');}
  if(photos[i]){
    const [file,label]=photos[i];
    md.push('!['+label+'](images/'+file+'.png)');
    if(process.argv[2])parts.push('<img alt="'+label+'" src="'+data(file)+'">');
  }
  sections.push('<section id="p'+i+'"><small>'+n+'　/　'+name+'</small><h2>'+title+'</h2>'+parts.join('')+'</section>');
}
fs.writeFileSync(path.join(root,'docs/guide.md'),md.join('\n\n')+'\n');
if(process.argv[2]){
  const links=pages.map(([name],i)=>'<a href="#p'+i+'">'+String(i+1).padStart(2,'0')+'　'+name+'</a>').join('');
  const title='自动阅卷 · 教师使用指南';
  fs.writeFileSync(process.argv[2],`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>
${['regular','medium'].map((weight,i)=>`@font-face{font-family:'Rongxian Songti';font-weight:${i?600:400};src:url(data:font/woff2;base64,${fs.readFileSync(path.join(__dirname,'../ui/assets/fonts/songti-interface-'+weight+'.woff2')).toString('base64')}) format('woff2')}`).join('\n')}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto!important}}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:15px}body{margin:0;color:#254964;background:linear-gradient(116deg,#f5fafc,#e3eff8);font:16px/1.95 'Rongxian Songti','Songti SC','STSong','SimSun','宋体',serif}
main{display:grid;grid-template-columns:192px minmax(0,1fr);gap:32px;max-width:1180px;margin:0 auto;padding:26px 24px 100px}
header{grid-column:1/-1;padding:20px}h1,h2{font-family:inherit;line-height:1.42}h1{font-size:clamp(30px,4vw,46px);margin:7px 0 12px}h2{font-size:30px;margin:8px 0 23px}p{margin:0;color:#416179}h3{font-size:17px;margin:20px 0 3px}small{color:#587d99;letter-spacing:.1em}
nav{position:sticky;top:22px;align-self:start;max-height:92vh;overflow:auto}a{color:#315879;text-decoration:none;display:block;border-radius:12px;padding:8px 16px}a:hover,a:focus{background:#fff}section{margin-bottom:22px;border:1px solid white;border-radius:22px;box-shadow:0 12px 32px -25px #25496550;background:#ffffffbd;padding:30px 40px}img{width:100%;border-radius:14px;border:1px solid #dce9f3;margin-top:24px}
@media(max-width:760px){main{display:block;padding:15px}nav{position:static;display:flex;flex-wrap:wrap;margin:0 0 24px}a{font-size:14px;padding:5px 10px}section{padding:22px}}@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}@media print{nav{display:none}main{display:block}section{break-inside:avoid;box-shadow:none}}
</style><!-- ${fs.readFileSync(path.join(__dirname,'../ui/assets/fonts/reading-LICENSE.txt'),'utf8').replaceAll('--','—')} --><main><header><small>教师工作台　/　v${version}</small><h1>${title}</h1><p>首次使用会自动弹出指南。以后可在「账号与设置 → 使用指南」重新查看。示例使用合成考试和答卷。</p></header><nav>${links}</nav><div>${sections.join('')}</div></main></html>`);
}
