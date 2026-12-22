'use strict';
const {createInterface}=require('node:readline');
const {JW_MCP_URL:url,JW_MCP_TOKEN:token}=process.env;
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
lines.on('line',async line=>{
  if(!line.trim())return;
  try{
    const res=await fetch(url,{method:'POST',body:line,
      headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream','X-Mcp-Token':token}});
    if(!res.ok)throw Error();
    const response=await res.text();
    if(response)process.stdout.write(response+'\n');
  }catch{
    let id=null;
    try{id=JSON.parse(line).id;}catch{}
    if(id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32603,message:'无法连接阅卷工具。'}})+'\n');
  }
});
