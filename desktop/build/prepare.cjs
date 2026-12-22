'use strict';
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {execFileSync:exec}=require('node:child_process');
const cache=path.resolve(process.env.JW_CACHE||path.join(__dirname,'.cache'));
const ver='45.8.2';
const electron={ 'darwin-arm64':'4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e','win32-x64':'995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3' };
const node={'darwin-arm64.tar.gz':'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd','win-x64.zip':'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'};
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function get(file,url,hash){
  const dest=path.join(cache,file);
  if(!fs.existsSync(dest)||digest(dest)!==hash){
    exec('curl',['-fSL','--retry','3','--proto','=https','--proto-redir','=https',url,'-o',dest+'.part'],{stdio:'inherit'});
    if(digest(dest+'.part')!==hash)throw Error('下载文件校验失败 '+file);
    fs.renameSync(dest+'.part',dest);
  }
  return dest;
}
function prepare(target){
  if(!Object.hasOwn(electron,target))throw Error('目标平台不支持');
  const win=target==='win32-x64',dir=path.join(cache,target);
  fs.mkdirSync(dir,{recursive:true});
  const zip='electron-v'+ver+'-'+target+'.zip';
  get(zip,'https://github.com/electron/electron/releases/download/v'+ver+'/'+zip,electron[target]);
  const [os,cpu]=target.split('-');
  const lock=path.join(__dirname,'cli/package-lock.json');
  if(!fs.existsSync(path.join(dir,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy'))||
      !fs.existsSync(path.join(dir,'package-lock.json'))||digest(path.join(dir,'package-lock.json'))!==digest(lock)){
    for(const f of ['package.json','package-lock.json'])fs.copyFileSync(path.join(__dirname,'cli',f),path.join(dir,f));
    exec('npm',['ci','--no-fund','--no-audit','--ignore-scripts','--os='+os,'--cpu='+cpu],{cwd:dir,stdio:'inherit'});
  }
  const native=require(path.join(dir,'node_modules/@bytedance/doubao-cli/artifacts.json')).platforms[target];
  const archive=get('doubao-'+target+'.pkg',native.url,native.sha256);
  fs.mkdirSync(path.join(dir,'doubao'),{recursive:true});
  exec('tar',['xf',archive,'-C',path.join(dir,'doubao'),'--strip-components','1']);
  if(win){
    const dest=path.join(dir,'doubao'),bin=path.join(dir,'node_modules/@tencent-ai/sandbox-cli-win32-x64/bin');
    const runtime=folder=>fs.readdirSync(folder).find(f=>f.toLowerCase()==='vcruntime140.dll');
    if(!runtime(dest)&&fs.existsSync(bin)){
      const dll=runtime(bin);
      if(dll)fs.copyFileSync(path.join(bin,dll),path.join(dest,'VCRUNTIME140.dll'));
    }
  }
  const file=win?'win-x64.zip':'darwin-arm64.tar.gz';
  const tar=get('node-'+file,'https://nodejs.org/dist/v24.22.3/node-v24.22.3-'+file,node[file]);
  const prefix='node-v24.22.3-'+(win?'win-x64':'darwin-arm64')+'/';
  exec('tar',['xf',tar,'-C',dir,'--strip-components','1',prefix+(win?'node.exe':'bin/node'),prefix+'LICENSE']);
  if(win){
    const nsis=get('nsis.7z','https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z','9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa');
    const seven=require('7zip-bin').path7za;fs.chmodSync(seven,0o755);
    exec(seven,['x',nsis,'-o'+path.join(cache,'nsis'),'-y']);
  }
  return dir;
}
module.exports={cache,ver,prepare};
