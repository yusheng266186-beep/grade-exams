'use strict';
const {ipcRenderer,contextBridge,webUtils}=require('electron');
let profileId;
contextBridge.exposeInMainWorld('desk',{
  // Native dialogs own all archive paths. The renderer only selects a job.
  call:(op,body)=>ipcRenderer.invoke('desk',op,op==='importJob'?{}:
    ['exportJob','promoteJob'].includes(op)?{id:body?.id}:body),
  drop:(id,files)=>ipcRenderer.invoke('desk','drop',{id,paths:files.map(f=>webUtils.getPathForFile(f))}),
  listen:fn=>{ipcRenderer.on('desk-event',(_,e)=>{
    if(e.type==='cloud')profileId=e.data.profileId;
    fn(e);
  });}
});
contextBridge.exposeInMainWorld('portalRoute',(key,args)=>ipcRenderer.invoke('portal',key,{profileId,...args}));
