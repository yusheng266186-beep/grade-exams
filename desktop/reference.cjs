'use strict';
// Runs in a disposable Node process. Neither the document nor its original path reaches the CLI.
const {ensure}=require('./workspace.cjs');
const {PNG}=require('pngjs');
const {unzipSync}=require('fflate');
const {DOMParser}=require('@xmldom/xmldom');
const {PDFiumLibrary}=require('@hyzyla/pdfium');

function pageNumbers(range,total){
  ensure(Number.isInteger(total)&&total>0,'PDF 没有可用页面。');
  const raw=String(range||'').trim().replace(/[，、]/g,',').replace(/[–—至]/g,'-');
  if(!raw&&total>12)throw Error('PDF 共 '+total+' 页。请填写本题的页码后重试，单次最多 12 页。');
  const pages=new Set();
  for(const entry of (raw||'1-'+total).split(',')){
    const m=/^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(entry);
    const a=Number(m?.[1]),b=Number(m?.[2]||a);
    ensure(a>=1&&a<=b&&b<=total,'PDF 共 '+total+' 页，页码请使用 1,3-5 这样的格式。');
    ensure(b-a<12,'请只选择与本题相关的页面，单次最多 12 页。');
    for(let i=a;i<=b;i++)pages.add(i);
  }
  ensure(pages.size<=12,'每次最多选择 12 页。');
  return [...pages].sort((a,b)=>a-b);
}
async function pdf(bytes,range){
  const lib=await PDFiumLibrary.init();
  let doc;
  try{
    try{doc=await lib.loadDocument(bytes);}catch{throw Error('无法读取 PDF。请检查文件是否损坏或需要密码。');}
    const images=[],total=doc.getPageCount();
    let size=0;
    for(const n of pageNumbers(range,total)){
      const page=doc.getPage(n-1);
      try{
        const {originalWidth:width,originalHeight:height}=page.getOriginalSize();
        ensure([width,height].every(v=>Number.isFinite(v)&&v>=1),'PDF 页面大小异常。');
        const result=await page.render({scale:Math.min(4,2050/Math.max(width,height)),colorSpace:'RGBA',transparent:false});
        const data=PNG.sync.write({width:result.width,height:result.height,data:Buffer.from(result.data)});
        size+=data.length;
        ensure(size<=48000000,'选中页的图片过大，请缩小页码范围。');
        images.push({label:'第 '+n+' 页',src:'data:image/png;base64,'+data.toString('base64')});
      }finally{page.close();}
    }
    return {images,total,text:''};
  }finally{doc?.destroy();lib.destroy();}
}
function docx(bytes){
  let size=0;
  const entries=unzipSync(bytes,{filter:({name,originalSize})=>{
    if(!/^(?:word\/document\.xml|word\/_rels\/document\.xml\.rels|word\/media\/[^/]+\.(?:png|jpe?g))$/i.test(name))return false;
    size+=originalSize;
    ensure(size<32000000&&(!/\.xml|\.rels$/i.test(name)||originalSize<4000000),'文档内容过大，请转成 PDF 后选择页码。');
    return true;
  }});
  const parse=key=>{
    ensure(entries[key],'未找到 Word 文档正文。');
    const xml=Buffer.from(entries[key]).toString('utf8');
    ensure(!/<!DOCTYPE|<!ENTITY/i.test(xml),'Word 文档包含不支持的外部定义。');
    return new DOMParser({onError:level=>{if(level!=='warning')throw Error('Word 文档格式异常。');}}).parseFromString(xml,'application/xml');
  };
  const rels=new Map();
  const relFile='word/_rels/document.xml.rels';
  if(entries[relFile])for(const r of Array.from(parse(relFile).getElementsByTagNameNS('*','Relationship'))){
    const target=r.getAttribute('Target');
    if(/^media\/[^/]+\.(png|jpe?g)$/i.test(target)&&r.getAttribute('TargetMode')!=='External')rels.set(r.getAttribute('Id'),'word/'+target);
  }
  let text='';
  const images=[],seen=new Map();
  // Preserve the structure of common Word equations instead of joining numerator and denominator.
  function formula(node,depth=0){
    ensure(depth<100,'公式层级过多，请使用 PDF。');
    if(node.localName==='t')return node.textContent;
    const kids=Array.from(node.childNodes).filter(c=>c.nodeType===1&&!c.localName.endsWith('Pr'));
    const value=c=>formula(c,depth+1);
    const part=name=>kids.filter(c=>c.localName===name).map(value).join('');
    switch(node.localName){
      case 'f':return '\\frac{'+part('num')+'}{'+part('den')+'}';
      case 'rad':return '\\sqrt'+(part('deg')?'['+part('deg')+']':'')+'{'+part('e')+'}';
      case 'sSup':case 'sSub':case 'sSubSup':
        return '{'+part('e')+'}'+(part('sub')?'_{'+part('sub')+'}':'')+(part('sup')?'^{'+part('sup')+'}':'');
      case 'd':return '('+part('e')+')';
      case 'm':case 'nary':case 'eqArr':case 'func':case 'limLow':case 'limUpp':
        throw Error('检测到复杂 Word 公式，请另存为 PDF 以保留数学排版。');
      default:return kids.map(value).join('');
    }
  }
  function visit(el,depth){
    ensure(depth<180,'文档层级过多，请转为 PDF。');
    if(['del','instrText','fallback'].includes(el.localName?.toLowerCase()))return;
    if(el.localName==='object'||el.localName==='imagedata')throw Error('文档含旧式公式或嵌入对象，请另存为 PDF。');
    if(el.localName==='oMath'){text+='\\('+formula(el)+'\\)';return;}
    if(el.localName==='t')text+=el.textContent;
    if(el.localName==='tab')text+='\t';
    if(el.localName==='br')text+='\n';
    if(el.localName==='blip'){
      const key=rels.get(el.getAttribute('r:embed'));
      ensure(key&&entries[key],'有未能读取的插图，请将 Word 文档另存为 PDF。');
      if(!seen.has(key)){
        const mime=/\.png$/i.test(key)?'png':'jpeg';
        ensure(images.length<12,'Word 文档插图过多，请另存为 PDF 并选择本题页码。');
        images.push({label:'插图 '+(images.length+1),src:'data:image/'+mime+';base64,'+Buffer.from(entries[key]).toString('base64')});
        seen.set(key,images.length);
      }
      text+='〔插图 '+seen.get(key)+'〕';
    }
    for(let child=el.firstChild;child;child=child.nextSibling)if(child.nodeType===1)visit(child,depth+1);
    if(el.localName==='p')text+='\n';
    if(el.localName==='tc')text+='\t';
  }
  visit(parse('word/document.xml').documentElement,0);
  ensure(text.trim()||images.length,'未识别到正文，请改用 PDF。');
  return {text:text.trim(),images,warning:'已提取 Word 正文和插图。公式、表格请核对，复杂排版建议使用 PDF。'};
}
async function parseReference({ext,base64,range}){
  ensure(typeof base64==='string'&&base64.length<=56000000&&base64.length>0,'单个文件须在 40 MB 以内且不为空。');
  const bytes=Buffer.from(base64,'base64');
  if(ext==='pdf')return pdf(bytes,range);
  if(ext==='docx'){
    try{return docx(bytes);}catch(e){throw Error(/[\u4e00-\u9fff]/.test(e.message)?e.message:'Word 文档损坏或已加密，请另存为 PDF。');}
  }
  throw Error('请选择 PDF 或 DOCX。');
}
module.exports={pageNumbers,parseReference};
