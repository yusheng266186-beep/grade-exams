'use strict';
// Runs with the app's standalone Node, so PTY never depends on Electron's native ABI.
const path=require('node:path');
const {findBin}=require('../orchestrator/config.cjs');
const pty=require(path.join(process.env.JW_CLI_ROOT,'node_modules','@lydell','node-pty'));
const isDoubao=process.argv[2]==='doubao';
const exe=isDoubao?findBin('doubao'):process.execPath;
const args=isDoubao?['login','--qr=small']:[findBin('codebuddy'),'--strict-mcp-config','--tools','','--setting-sources','user'];
const term=pty.spawn(exe,args,{name:'xterm-256color',cols:94,rows:32,cwd:process.cwd(),env:{...process.env,TERM:'xterm-256color'},useConpty:true});
term.onData(text=>{if(process.connected)process.send(text);});
term.onExit(({exitCode})=>process.exit(exitCode||0));
process.on('message',msg=>{if(msg.type==='key') term.write(msg.data);else if(msg.type==='stop')term.kill();});
process.on('disconnect',()=>term.kill());
