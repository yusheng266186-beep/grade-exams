'use strict';
const {ipcRenderer,contextBridge,webUtils}=require('electron');
contextBridge.exposeInMainWorld('desk',{
  call:(op,body)=>ipcRenderer.invoke('desk',op,body),
  drop:(id,files)=>ipcRenderer.invoke('desk','drop',{id,paths:files.map(f=>webUtils.getPathForFile(f))}),
  listen:fn=>{ipcRenderer.on('desk-event',(_,e)=>fn(e));}
});
contextBridge.exposeInMainWorld('portalRoute',(key,args)=>ipcRenderer.invoke('portal',key,args));
