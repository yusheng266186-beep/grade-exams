'use strict';
const path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const {onPaper}=require('../../engine/platform.cjs');
function site(){
  const location=new URL('https://www.istudyway.com.cn/zhihuiyun/readoverhomework/index.html#/');
  const marks=[],events=[];
  const question={name:'18',score:10,paperTestId:'q'};
  const owner={fkMarkingBlockId:'block',fkPaperId:'paper',fkMarkingTeacherId:'teacher',fkMarkingBlockAttrId:'attr',fkSchoolId:'school',type:1};
  const state={examName:'测试学期',blockListAct:0,questionVos:[question],markingMode:1,
    blockList:[{blockName:'18',totalCount:5,markingBlockId:'block',fkPaperId:'paper'}],upMarkingResultJson:owner};
  const prefix='/testpaper-customer-3.0/';
  const rdurl={
    hasReadListInfo:prefix+'tpMarking/findCompletedTaskContent',
    saveRepeatResult:prefix+'tpMarking/saveRepeatResult',
    hasReadList:prefix+'tpMarking/findCompletedTaskList',
    singleGet:prefix+'tpMarking/getMarkingContent',
    singleSend:prefix+'tpMarking/uploadMarkingResult',
    getManyContent:prefix+'tpBatchMarking/getBatchMarkingContent',
    uploadManyResult:prefix+'tpBatchMarking/uploadMarkingResult',
    removeMarkingTask:prefix+'tpBatchMarking/removeMarkingTask'
  };
  const methods={
    getMarkingCont(){},
    getManyContent(){return this.http.request({url:rdurl.getManyContent,data:{...owner,batchMarkinNumber:this.multiPersonNum}})},
    uploadMarkingResult(data){return this.http.request({url:rdurl.uploadManyResult,data})},
    suresubmitResult(){
      this.uploadMarkingResult(this.multiPersonList.map(({content,score})=>({...owner,...content,blockScore:score,
        markingPaperRecordVoList:[{score,fkPaperStudentAnswerId:content.answerList[0].paperStudentAnswerId}]})));
    }
  };
  const config={loseReceipt:false};
  const answer=n=>({content:{markingTaskDistributeId:'d'+n,fkPaperStudentId:'s'+n,answerList:[{paperStudentAnswerId:'a'+n,paperTestId:'q'}],
    answerFiles:['https://www.istudyway.com.cn/P0'+n+'.png']}});
  const http={request:async({url,data})=>{
    const op=Object.keys(rdurl).find(k=>rdurl[k]===url);
    events.push(op);
    if(op==='hasReadList'){
      if(config.offline)throw Error('synthetic offline');
      return {list:structuredClone(marks)};
    }
    if(op==='hasReadListInfo'){
      const d=data.fkMarkingTaskDistributeId;
      const h=marks.find(m=>m.markingTaskDistributeId===d);
      return {fkMarkingTaskDistributeId:d,fkPaperStudentId:h.fkPaperStudentId,
        answerList:[{fkMarkingPaperRecordId:'record'+d,fkPaperTestId:'q',score:h.score}],
        originalAnswerPics:answer(d.slice(1)).content.answerFiles};
    }
    if(op==='saveRepeatResult'){
      const m=marks.find(h=>h.fkPaperStudentId===data.fkPaperStudentId);
      if(config.disconnectOnChange){config.offline=true;config.disconnectOnChange=false;}
      if(!config.noChange)m.score=data.blockScore;
      return {data:{success:1}};
    }
    if(op==='removeMarkingTask')return {success:1};
    if(op==='singleGet')return {success:1,data:answer(marks.length+1)};
    if(op==='getManyContent')return {success:1,data:Array.from({length:data.batchMarkinNumber},(_,i)=>answer(marks.length+i+1))};
    if(op==='singleSend'||op==='uploadManyResult'){
      const payload=Array.isArray(data)?data:[data];
      for(const row of payload)marks.push({fkPaperStudentId:row.fkPaperStudentId,score:row.blockScore,markingTaskDistributeId:row.markingTaskDistributeId});
      if(config.loseReceipt)throw Error('synthetic connection loss');
      return {success:1,completedCount:marks.length};
    }
    throw Error('unhandled operation');
  }};
  const v={$options:{methods},$data:state,http,ajaxUrl:{rdurl}};
  class Image{naturalWidth=1150;naturalHeight=670;async decode(){}}
  const document={
    hasFocus:()=>true,visibilityState:'visible',querySelectorAll:()=>[{__vue__:v}],
    createElement:()=>{
      let png;
      return {getContext:()=>({drawImage:im=>{
        const name=path.basename(new URL(im.src).pathname);
        if(!/^P0[1-5]\.png$/.test(name))throw Error('fixture image missing');
        png=fs.readFileSync(path.join(__dirname,'../sample',name)).toString('base64');
      }}),toDataURL:()=>'data:image/png;base64,'+png};
    }
  };
  const call=vm.runInNewContext('('+onPaper.toString()+')',{atob,crypto:require('node:crypto').webcrypto,URL,URLSearchParams,TextEncoder,document,Image,location});
  return {call,marks,events,owner,state,config,location};
}
module.exports={site};
