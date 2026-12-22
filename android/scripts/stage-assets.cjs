'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),desktop=path.join(root,'desktop');
const {version,dependencies}=require('../../desktop/package.json');
const dry=process.argv.includes('--dry-run');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'grade-assets-'));
const dest=dry?path.join(temp,'app'):path.join(root,'android/app/src/main/assets/app');
const cli='@tencent-ai/codebuddy-code';
function runtimeModules(){
  const cache=path.join(desktop,'build/.cache',process.platform+'-'+process.arch,'node_modules');
  if(dry&&fs.existsSync(path.join(cache,cli,'package.json'))&&require(path.join(cache,cli,'package.json')).version==='2.191.3')return cache;
  const cwd=path.join(temp,'cli');
  fs.cpSync(path.join(desktop,'build/cli'),cwd,{recursive:true,filter:p=>path.basename(p)!=='node_modules'});
  execFileSync('npm',['ci','--omit=optional','--ignore-scripts','--no-audit','--no-fund'],{cwd,stdio:'inherit'});
  return path.join(cwd,'node_modules');
}
function copy(target,src=path.join(root,target)){
  fs.cpSync(src,path.join(dest,target),{recursive:true,filter:file=>{
    const name=path.basename(file);
    return !name.startsWith('.')&&!/^(vendor|native|@lydell|@bytedance|sandbox-cli.*)$/.test(name)&&
      !/\.(node|exe|dll|so|dylib|map|d\.ts)$/.test(name)&&!fs.lstatSync(file).isSymbolicLink();
  }});
}
try{
  const modules=runtimeModules();
  fs.rmSync(dest,{recursive:true,force:true});
  for(const item of ['engine','orchestrator','commander.cjs','grade.cjs','LICENSE','package.json','desktop/package.json','desktop/ui','desktop/sample','android/host'])copy(item);
  for(const name of ['controller','brain','mcp-server','mcp-stdio-bridge','workspace','archive','assistant','worker','demo','task-progress','rubric-agent','reference',
    'cloud-core','cloud-profiles','cloud-account','cloud-navigation','codebuddy-accounts','codebuddy-login','codebuddy-acp-login'])copy('desktop/'+name+'.cjs');
  for(const dep of Object.keys(dependencies))copy('desktop/node_modules/'+dep);
  for(const asset of ['LICENSE','dist/katex.min.css','dist/katex.min.js','dist/contrib/auto-render.min.js','dist/fonts'])
    copy('desktop/node_modules/katex/'+asset);
  copy('runtime/node_modules',modules);
  const cb=path.join(dest,'runtime/node_modules',cli);
  if(require(path.join(cb,'package.json')).version!=='2.191.3'||!fs.existsSync(path.join(cb,'bin/codebuddy')))throw Error('CodeBuddy 2.191.3 missing');
  const hash=createHash('sha256');
  const files=[];
  let bytes=0;
  for(const rel of fs.readdirSync(dest,{recursive:true}).sort()){
    const file=path.join(dest,rel);
    if(/(^|[/\\])(vendor|node-pty[^/\\]*|sandbox-cli[^/\\]*)([/\\]|$)/.test(rel))throw Error(rel);
    if(!fs.statSync(file).isFile())continue;
    const data=fs.readFileSync(file);
    hash.update(rel).update('\0').update(String(data.length)).update('\0').update(data);
    files.push(rel.split(path.sep).join('/'));bytes+=data.length;
  }
  if(dry)console.log(files.filter(f=>/^desktop\/(brain|mcp-server|mcp-stdio-bridge)\.cjs$/.test(f)).join('\n'));
  fs.writeFileSync(path.join(dest,'bundle-files.txt'),files.join('\n'));
  const id=version+'-'+hash.digest('hex');
  fs.writeFileSync(path.join(dest,'bundle-version.txt'),id+'\n');
  require(path.join(dest,'android/host/android-host.cjs'));
  require(path.join(dest,'desktop/reference.cjs'));
  const cliVersion=execFileSync(process.execPath,[path.join(cb,'bin/codebuddy'),'--version'],{
    cwd:temp,encoding:'utf8',env:{...process.env,HOME:temp,DISABLE_AUTOUPDATER:'1',CODEBUDDY_DISABLE_AUTOUPDATE:'1'}
  });
  if(!cliVersion.includes('2.191.3'))throw Error('Staged CLI version mismatch');
  console.log(dry?'Dry run':'Staged',id,files.length,'files',bytes,'bytes, no vendor/node-pty/sandbox-cli');
}finally{fs.rmSync(temp,{recursive:true,force:true});}
