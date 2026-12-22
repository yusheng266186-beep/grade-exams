'use strict';
// Rebuild both targets from a single Apple Silicon host without Wine or external runtime lookups.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {cache,ver,prepare}=require('./prepare.cjs');
const {generate}=require('./assets.cjs');
const desktop=path.resolve(__dirname,'..'),root=path.resolve(desktop,'..'),pkg=require('../package.json');
const build=path.join(__dirname,'.dist'),out=path.resolve(process.env.JW_OUT||path.join(build,'installers'));
const art=path.join(__dirname,'.art','app');
function run(exe,args,opts={}){
  execFileSync(exe,args,{stdio:'inherit',...opts});
}
function copy(src,to,filter){
  fs.cpSync(src,to,{recursive:true,verbatimSymlinks:true,filter});
}
const reset=p=>{fs.rmSync(p,{recursive:true,force:true});fs.mkdirSync(p,{recursive:true});};
function stage(){
  const dir=path.join(build,'app-code');
  reset(dir);
  for(const item of ['engine','orchestrator','commander.cjs','grade.cjs','LICENSE']){
    copy(path.join(root,item),path.join(dir,item));
  }
  for(const item of ['archive.cjs','auth.cjs','codebuddy-accounts.cjs','codebuddy-login.cjs','codebuddy-acp-login.cjs','controller.cjs','brain.cjs','mcp-server.cjs','mcp-stdio-bridge.cjs','cloud-core.cjs','demo.cjs','main.cjs','agent-bridge.cjs','cloud.cjs','cloud-profiles.cjs','cloud-navigation.cjs','cloud-account.cjs','cloud-fill.cjs','workspace.cjs','task-progress.cjs','worker.cjs','rubric-agent.cjs','assistant.cjs','reference.cjs','preload.cjs','package.json','ui','sample']){
    copy(path.join(desktop,item),path.join(dir,'desktop',item),file=>path.basename(file)!=='.DS_Store');
  }
  // The four document readers are pure JS/WASM, with no native or transitive dependencies.
  for(const name of Object.keys(pkg.dependencies)){
    const rel=path.join('node_modules',name);
    copy(path.join(desktop,rel),path.join(dir,'desktop',rel));
  }
  for(const asset of ['LICENSE','dist/katex.min.css','dist/katex.min.js','dist/contrib/auto-render.min.js','dist/fonts']){
    const rel=path.join('node_modules','katex',asset);
    copy(path.join(desktop,rel),path.join(dir,'desktop',rel));
  }
  const metadata={...pkg,main:'desktop/main.cjs'};
  delete metadata.scripts;delete metadata.devDependencies;
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify(metadata,null,2));
  return dir;
}
function nsis(appDir){
  const compiler=path.join(cache,'nsis','mac','makensis'),dest=path.join(out,'自动阅卷-'+pkg.version+'-Windows-x64-Setup.exe');
  const uninstaller=path.join(build,'remove.nsh');
  const all=fs.readdirSync(appDir,{recursive:true}).sort((a,b)=>b.length-a.length);
  const cleanup=all.map(name=>{
    const rel=name.replaceAll('/','\\').replaceAll('$','$$$$');
    return (fs.lstatSync(path.join(appDir,name)).isDirectory()?'RMDir':'Delete')+' "$INSTDIR\\'+rel+'"';
  });
  fs.writeFileSync(uninstaller,'\uFEFF'+cleanup.join('\r\n')+'\r\n');
  run(compiler,['-V3','-INPUTCHARSET','UTF8','-DVERSION='+pkg.version,'-DICONFILE='+art+'.ico','-DARTDIR='+path.dirname(art),'-DDEST='+dest,'-DAPPDIR='+appDir,'-DUNINSTALL='+uninstaller,path.join(__dirname,'setup.nsi')],{env:{...process.env,NSISDIR:path.dirname(path.dirname(compiler))}});
}
function signBundle(bundle,identity=process.env.JW_MAC_SIGN_IDENTITY||'-',execute=run) {
  // Resources contain vendor-signed CLI executables. Leave them byte-for-byte intact.
  for(const p of fs.readdirSync(path.join(bundle,'Contents/Frameworks')).filter(f=>f.endsWith('.framework'))){
    execute('codesign',['--force','--deep','--sign',identity,'--timestamp=none',path.join(bundle,'Contents/Frameworks',p)]);
  }
  for(const p of fs.readdirSync(path.join(bundle,'Contents/Frameworks')).filter(f=>f.endsWith('.app'))){
    execute('codesign',['--force','--sign',identity,'--timestamp=none',path.join(bundle,'Contents/Frameworks',p)]);
  }
  execute('codesign',['--force','--sign',identity,'--timestamp=none',bundle]);
  execute('codesign',['--verify','--deep','--strict','--verbose=1',bundle]);
}
function dmg(bundle) {
  signBundle(bundle);
  const disk=path.join(build,'disk');
  reset(disk);
  fs.renameSync(bundle,path.join(disk,'自动阅卷.app'));
  fs.symlinkSync('/Applications',path.join(disk,'Applications'));
  fs.copyFileSync(art+'.icns',path.join(disk,'.VolumeIcon.icns'));
  run('SetFile',['-a','C',disk]);
  const dest=path.join(out,'自动阅卷-'+pkg.version+'-macOS-arm64.dmg');
  run('hdiutil',['create','-ov','-fs','HFS+','-srcfolder',disk,'-volname','自动阅卷','-format','UDZO','-imagekey','zlib-level=6',dest]);
  run('hdiutil',['verify',dest]);
}
async function pack(){
  const {packager}=await import('@electron/packager');
  await generate();
  fs.mkdirSync(out,{recursive:true});
  const dir=stage();
  const targets=process.argv.length>2?process.argv.slice(2):['darwin-arm64','win32-x64'];
  for(const target of targets){
    const [platform,arch]=target.split('-'),win=platform==='win32';
    const runtime=prepare(target);
    const [folder]=await packager({dir,out:path.join(build,'pack'),overwrite:true,platform,arch,asar:false,
      name:pkg.productName,executableName:win?'AutoGrading':pkg.productName,icon:art+(win?'.ico':'.icns'),
      appBundleId:'cn.yusheng.autograding',appVersion:pkg.version,appCategoryType:'public.app-category.education',
      electronVersion:ver,electronZipDir:cache,prune:false,osxSign:false,osxNotarize:false,
      win32metadata:{CompanyName:pkg.author,ProductName:pkg.productName,FileDescription:'自动阅卷 · 教师工作台'}});
    const bundle=win?folder:path.join(folder,'自动阅卷.app');
    const res=path.join(bundle,win?'resources':'Contents/Resources');
    if(win)fs.copyFileSync(art+'.ico',path.join(res,'app.ico'));
    if(!win){
      fs.copyFileSync(path.join(folder,'LICENSE'),path.join(res,'LICENSE.electron.txt'));
      fs.copyFileSync(path.join(folder,'LICENSES.chromium.html'),path.join(res,'LICENSES.chromium.html'));
    }
    const embedded=path.join(res,'runtime');reset(embedded);
    for(const file of ['node_modules','doubao',win?'node.exe':'bin','LICENSE','package.json','package-lock.json']){
      copy(path.join(runtime,file),path.join(embedded,file),f=>!['.bin','.DS_Store'].includes(path.basename(f))&&!f.endsWith('.pdb'));
    }
    if(!win){
      // macOS registers each Doubao service and client as a foreground app
      // using the enclosing directory's icon. Keep the vendor binary intact
      // and set the activation policy before signing. The bundled CLI's
      // existing resources directory takes precedence over a sibling plist.
      const info=path.join(embedded,'doubao','resources','Info.plist');
      fs.copyFileSync(path.join(__dirname,'doubao-mac.plist'),info,fs.constants.COPYFILE_EXCL);
      run('plutil',['-lint',info]);
    }
    const rootNode=path.join(embedded,win?'node.exe':'bin/node');
    const entry=path.join(res,'app/desktop/main.cjs');
    for(const f of [rootNode,entry,path.join(embedded,'doubao',win?'doubao.exe':'doubao'),path.join(embedded,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy')]){
      if(!fs.statSync(f).size)throw Error('缺少文件 '+f);
    }
    if(win)nsis(folder);else dmg(bundle);
  }
}
module.exports={signBundle};
if(require.main===module)pack().catch(e=>{console.error(e);process.exitCode=1});
