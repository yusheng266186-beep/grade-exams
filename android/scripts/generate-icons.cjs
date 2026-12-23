'use strict';
const fs=require('node:fs'),path=require('node:path');
const {Resvg}=require('../../desktop/node_modules/@resvg/resvg-js');
const {DOMParser}=require('../../desktop/node_modules/@xmldom/xmldom');
const res=path.resolve(__dirname,'../app/src/main/res');
const read=name=>fs.readFileSync(path.resolve(__dirname,'../../desktop',name),'utf8');
const mark=read('ui/assets/mark.svg'),tile=read('build/tile.svg');
const parse=svg=>new DOMParser().parseFromString(svg,'image/svg+xml');
const art=parse(mark),canvas=parse(tile).getElementById('canvas');
const paths=Array.from(art.getElementsByTagName('path'));
const android='http://schemas.android.com/apk/res/android';
function put(name,data){
  const file=path.join(res,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,data);
}
function render(svg,size=128){
  return new Resvg(svg,{font:{loadSystemFonts:false},fitTo:{mode:'width',value:size}});
}
const svg=body=>`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">${body}</svg>`;
const round=n=>Number(n.toFixed(3));
function vector(size,body){
  return `<vector xmlns:android="${android}" xmlns:aapt="http://schemas.android.com/aapt"
    android:width="${size}dp" android:height="${size}dp" android:viewportWidth="${size}" android:viewportHeight="${size}">
${body}
</vector>
`;
}
// SVG gradients are relative to each path's bounds. Android uses viewport coordinates.
function gradient(d,g,box){
  const x=i=>round(box.x+g.getAttribute('x'+i)*box.width);
  const y=i=>round(box.y+g.getAttribute('y'+i)*box.height);
  const stops=Array.from(g.getElementsByTagName('stop'),s=>
    `                    <item android:offset="${Number(s.getAttribute('offset'))}" android:color="${s.getAttribute('stop-color')}"/>`);
  return `        <path android:pathData="${d}">
            <aapt:attr name="android:fillColor">
                <gradient android:type="linear" android:startX="${x(1)}" android:startY="${y(1)}" android:endX="${x(2)}" android:endY="${y(2)}">
${stops.join('\n')}
                </gradient>
            </aapt:attr>
        </path>`;
}
function foreground(size,scale,mono){
  // Center the 104 by 88 glyph at (64,63). Its farthest tip is 68.12 units away.
  const shift=n=>round(size/2-scale*n);
  const lines=paths.map(p=>{
    const d=p.getAttribute('d'),fill=p.getAttribute('fill');
    if(mono)return fill.startsWith('#')?'':`        <path android:fillColor="#FFFFFF" android:pathData="${d}"/>`;
    if(fill.startsWith('#'))return `        <path android:fillColor="${fill}" android:pathData="${d}"/>`;
    const box=render(svg(`<path d="${d}"/>`)).getBBox();
    return gradient(d,art.getElementById(fill.slice(5,-1)),box);
  });
  if(mono){
    // VectorDrawable <clip-path> does not accept android:fillType; use opposite winding (CCW) to cut the shaft under nonZero fill.
    const reverseCut='M38 107L57 88C72 65 91 41 116 19Q69 50 38 107Z';
    lines.unshift(`        <clip-path android:pathData="M0 0H128V128H0Z ${reverseCut}"/>`);
  }
  return vector(size,`    <group android:scaleX="${scale}" android:scaleY="${scale}" android:translateX="${shift(64)}" android:translateY="${shift(63)}">
${lines.filter(Boolean).join('\n')}
    </group>`);
}
put('drawable/ic_launcher_background.xml',vector(108,gradient('M0 0H108V108H0Z',canvas,{x:0,y:0,width:108,height:108})));
put('drawable/ic_launcher_foreground.xml',foreground(108,.48,false));
put('drawable/ic_launcher_monochrome.xml',foreground(108,.48,true));
put('drawable/ic_stat_grading.xml',foreground(24,.192,true));

const glyph=mark.slice(mark.indexOf('>')+1,mark.lastIndexOf('</svg>'));
const square=tile.replace('<!--glyph-->',glyph);
const circle=svg(`<defs>${canvas}</defs><circle cx="64" cy="64" r="64" fill="url(#canvas)"/>
  <g transform="translate(6 6) scale(.91)">${glyph}</g>`);
for(const name of ['ic_launcher','ic_launcher_round']){
  put('mipmap-anydpi-v26/'+name+'.xml',`<adaptive-icon xmlns:android="${android}">
    <background android:drawable="@drawable/ic_launcher_background"/>
    <foreground android:drawable="@drawable/ic_launcher_foreground"/>
    <monochrome android:drawable="@drawable/ic_launcher_monochrome"/>
</adaptive-icon>
`);
  for(const [density,size] of Object.entries({mdpi:48,hdpi:72,xhdpi:96,xxhdpi:144,xxxhdpi:192})){
    const png=render(name==='ic_launcher'?square:circle,size).render().asPng();
    put('mipmap-'+density+'/'+name+'.png',png);
  }
}
