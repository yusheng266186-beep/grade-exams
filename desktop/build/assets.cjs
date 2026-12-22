'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync:exec}=require('node:child_process');
const {Resvg}=require('@resvg/resvg-js');
const root=path.resolve(__dirname,'..');
const file=(...parts)=>path.join(root,...parts);
const out=file('build','.art');
const put=(p,b)=>fs.writeFileSync(p,b);
// The installer uses uncompressed, bottom-up 24-bit bitmap artwork.
function bitmap(svg,name) {
  const art=new Resvg(svg).render(),{width:w,height:h,pixels}=art;
  const stride=(w*3+3)&~3;
  const bmp=Buffer.alloc(54+stride*h);
  bmp.write('BM');
  for(const [offset,value] of [[2,bmp.length],[10,54],[14,40],[18,w],[22,h],[34,h*stride]])bmp.writeUInt32LE(value,offset);
  bmp.writeUInt16LE(1,26);bmp.writeUInt16LE(24,28);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const start=(y*w+x)*4,pos=54+stride*(h-y-1)+3*x;
    for(let k=0;k<3;k++)bmp[pos+k]=pixels[start+2-k];
  }
  put(path.join(out,name+'.bmp'),bmp);
}
const icons='log-in house panels-top-left clipboard-list activity chart-no-axes-combined chart-column notebook-pen book-open-check library-big calendar-days layout-grid arrow-up-right arrow-right arrow-left chevron-right chevron-left chevron-down cloud cloud-check cloud-upload cloud-download file-check-2 file-pen-line file-text folder-open folder-clock folder-plus folder settings-2 plus x trash-2 check check-check upload download images image search sliders-horizontal list-checks list-filter clipboard-check book-open refresh-cw rotate-cw rotate-ccw monitor-check circle-check circle-help circle-alert info play flask-conical shield-check file-search scan-line scan-eye square square-check-big pause circle-stop triangle-alert circle-user-round fullscreen maximize-2 user-round-check lock-keyhole eye table-2 pencil-line pen-line layers-3 gauge laptop history clock-3 file-spreadsheet save archive zoom-in zoom-out panel-right list-restart list-ordered circle-dot server-cog circle-play copy square-arrow-out-up-right tags graduation-cap folder-input mouse-pointer-click calendar-range landmark library settings book-marked hard-drive network loader-circle inbox timer list minus external-link columns-2 database hand-heart circle-arrow-right arrow-down-to-line monitor-up panel-top book-text receipt-text book-open-text minimize-2 camera moon'.split(' ');
async function generate(){
  fs.mkdirSync(out,{recursive:true});
  const html={};
  for(const id of icons){
    const svg=fs.readFileSync(file('node_modules/lucide-static/icons',id+'.svg'),'utf8');
    html[id]=svg.slice(svg.indexOf('<svg')).replace('stroke-width="2"','stroke-width="1.65"').trim();
  }
  put(file('ui/assets/icons.js'),'window.icons='+JSON.stringify(html)+';\n');
  for(const [a,b] of [['lucide-static/LICENSE','lucide-LICENSE'],['@xterm/xterm/LICENSE','xterm-LICENSE'],['@xterm/xterm/lib/xterm.js','xterm.js'],['@xterm/xterm/css/xterm.css','xterm.css']]){
    fs.copyFileSync(file('node_modules',a),file('ui/assets',b));
  }
  fs.mkdirSync(file('sample'),{recursive:true});
  const demo=[
    ['(x - 2)² - 1','(2, -1)','(x - 1)(x - 3) = 0','x = 1   or   x = 3'],
    ['(x - 2)² - 1','(2, -1)','(x - 1)(x - 3) = 0','x = 1'],
    ['(x - 2)² - 1','(2, -1)','(x - 1)(x - 3) = 0',''],
    ['(x - 2)² - 1','(2, 1)','(x - 1)(x - 3) = 0','x = 1   or   x = 3'],
    [],['(x - 2)² - 1','','(x - 1)(x - 3) = 0','x = 1   or   x = 3'],
    ['(x - 2)² - 1','(2, -1)','x² - 4x + 3 = 0','x = 3   or   x = 1'],
    ['(x - 2)² - 1','(2, -1)','','']
  ];
  demo.forEach((a,i)=>{
    const lines=a.length?['f (x) = '+a[0],a[1]?'V = '+a[1]:'',a[2],a[3]]:[];
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1150" height="670"><rect width="100%" height="100%" fill="#fffefb"/><rect x="32" y="32" width="1086" height="606" fill="none" stroke="#637890" stroke-width="2"/><g font-family="Georgia" fill="#344961"><text x="84" y="108" font-size="38">18.    f (x) = x² − 4x + 3</text><text x="880" y="108" font-size="24">SAMPLE  /  0${i+1}</text><path d="M32 146H1118 M78 255H1070 M78 365H1070 M78 475H1070 M78 585H1070" fill="none" stroke="#b0bcc8"/>${lines.map((l,n)=>`<text x="${120+i*4}" y="${232+110*n}" font-style="italic" font-size="52" fill="#203040">${l}</text>`).join('')}</g></svg>`;
    put(file('sample','P0'+(i+1)+'.png'),new Resvg(svg).render().asPng());
  });
  const glyph=fs.readFileSync(file('ui/assets/mark.svg'),'utf8').replace(/^<svg[^>]+>/,'').replace('</svg>','');
  const finish=`<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314">
    <defs><linearGradient id="frost" x2=".7" y2="1"><stop stop-color="#f8fcff"/><stop offset="1" stop-color="#c4dcec"/></linearGradient></defs>
    <rect width="164" height="314" fill="url(#frost)"/>
    <g stroke="#729aba" fill="none" opacity=".4"><circle cx="82" cy="135" r="77" stroke-dasharray="1 4"/>
      <circle cx="82" cy="135" r="68" stroke="white"/><path d="M0 252H164M0 263H132M12 274H106M116 34h12m-6-6v12"/></g>
    <g transform="translate(26 80) scale(.875)">${glyph}</g>
    <text x="82" y="232" text-anchor="middle" fill="#496f8e" font-family="Songti SC,SimSun,serif" font-size="10" font-weight="600" letter-spacing="2.2">AUTO GRADING</text>
  </svg>`;
  bitmap(finish,'welcome');
  bitmap(`<svg xmlns="http://www.w3.org/2000/svg" width="150" height="57"><rect width="150" height="57" fill="white"/><g transform="translate(90 2) scale(.41)">${glyph}</g></svg>`,'banner');
  const source=fs.readFileSync(file('build/tile.svg'),'utf8').replace('<!--glyph-->',glyph);
  const iconset=path.join(out,'app.iconset');fs.mkdirSync(iconset,{recursive:true});
  function png(size,mac=false){
    // Windows uses all available pixels. Leave space around the macOS tile for its shadow.
    let svg=source;
    if(size<=32)svg=svg.replace('translate(6 6) scale(.91)','translate(1 1) scale(.985)');
    if(mac){
      const scale=size<=32?.887:.82;
      const gap=(128-128*scale)/2;
      svg=svg.replace('</defs>',`</defs><g transform="translate(${gap} ${gap}) scale(${scale})">
        <use href="#base" fill="#0f213a" opacity=".22" transform="translate(0 3)" filter="url(#soft)"/>`).replace('</svg>','</g></svg>');
    }
    return new Resvg(svg,{fitTo:{mode:'width',value:size}}).render().asPng();
  }
  for(const n of [16,32,128,256,512]){
    put(path.join(iconset,'icon_'+n+'x'+n+'.png'),png(n,true));
    put(path.join(iconset,'icon_'+n+'x'+n+'@2x.png'),png(2*n,true));
  }
  exec('iconutil',['-c','icns',iconset,'-o',path.join(out,'app.icns')]);
  const {default:pngToIco}=await import('png-to-ico');
  put(path.join(out,'app.ico'),await pngToIco([256,128,96,64,48,40,32,24,20,16].map(n=>png(n))));
}
if(require.main===module)generate().catch(e=>{console.error(e);process.exitCode=1});
module.exports={generate};
