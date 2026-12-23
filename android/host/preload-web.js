'use strict';
(()=>{
  const tag=document.currentScript,token=tag.dataset.token;
  tag.removeAttribute('data-token');
  let profileId,events,pendingImport=false;
  window.androidDesk=action=>{
    if(action==='import'){
      if(!events){pendingImport=true;return;}
      command('importJob').catch(e=>toast(e.message));
    }else if(action==='back'){
      const editor=document.querySelector('#writingDesk');
      if(editor.open){editor.close();return true;}
      return deskNav.handleBack();
    }
  };
  const listeners=new Set();
  async function post(route,payload){
    const res=await fetch('/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Desk-Token':token},body:JSON.stringify(payload)});
    if(route==='desk')return res.json();
    const {value,error}=await res.json();
    if(error)throw Error(error);
    return value;
  }
  window.desk={
    async call(op,body){
      if(op==='importJob')body={};
      if(['exportJob','promoteJob'].includes(op))body={id:body?.id};
      const reply=await post('desk',{op,body});
      if(op==='online'&&reply.value)profileId=reply.value.profileId;
      return reply;
    },
    drop:(id,files)=>window.desk.call('select',{id}),
    listen(fn){
      listeners.add(fn);
      if(events)return;
      // EventSource reconnects using the host's retry interval.
      events=new EventSource('/api/events?token='+encodeURIComponent(token));
      if(pendingImport)queueMicrotask(()=>window.androidDesk('import'));
      events.addEventListener('desk-event',e=>{
        const event=JSON.parse(e.data);
        if(event.type==='cloud')profileId=event.data.profileId;
        for(const listener of listeners)listener(event);
      });
    }
  };
  window.portalRoute=(key,args)=>post('portal',{key,args:{profileId,...args}});
})();
