'use strict';
// Units are completed paper steps, never elapsed time. A group earns credit
// only after its response passes validation. A third rating delays the merge.
// Actual platform totals travel separately on the 'progress' channel.
function taskProgress(mode,notify){
  let scope,total,from=0,to=1,highest=0,previousTotal,doneBefore=0,serial=0,sequence=0;
  function report(percent,stage,detail){
    highest=Math.max(highest,Math.min(99.9,Math.floor(percent*1000)/10));
    notify('activity',{percent:highest,stage,detail});
  }
  function begin(kind,count,withAudit=false){
    if(kind===scope&&kind==='grading'){
      // A retry resumes the remaining part of the original task.
      doneBefore=Math.max(0,previousTotal-count);
    }else{
      from=kind==='audit'&&scope==='grading'?to:0;
      to=withAudit ? .90 : 1;
      scope=kind;previousTotal=count;doneBefore=0;
    }
    total=previousTotal;
    const label={grading:'核对题目与细则',audit:'准备分层抽查',revision:'准备变更回评'}[kind];
    report(from,label,'本次 '+count+' 份');
  }
  function batch(offset,size){
    const seq=++serial,no=++sequence;
    const write=scope==='grading'&&mode!=='trial';
    const units=write?6:5;
    const prefix=scope==='audit'?'抽查':scope==='revision'?'回评':mode==='trial'?'试评':'阅卷';
    const base=doneBefore+offset,tag=prefix+' · 第 '+no+' 批';
    const ids={A:new Set(),B:new Set(),C:new Set(),third:new Set(),merged:new Set()};
    let count=size,cached=0;
    function update(step,credits,detail){
      if(seq!==serial)return;
      const portion=(base+credits/units)/Math.max(1,total);
      report(from+(to-from)*portion,tag+' · '+step,detail);
    }
    update('读取答卷',0,'已处理 '+base+' / '+total+' 份');
    return {
      received(n,onlyBatch=false){
        count=n;
        if(onlyBatch){size=n;total=n;}
        update('独立双评',count,'本批 '+count+' 份');
      },
      rating(role,keys){
        if(role==='cache')cached=keys.length;
        for(const key of keys){
          if(role==='cache')for(const k of ['A','B','merged'])ids[k].add(key);
          else ids[role].add(key);
        }
        const third=ids.third.size-ids.C.size;
        const label=ids.merged.size===count?'合分校验':third>0?'三评复核':'独立双评';
        const detail=third>0?'三评 '+ids.C.size+' / '+ids.third.size+' 份':
          cached&&ids.merged.size===count?'已合分 '+count+' 份，复用 '+cached+' 份':
          '一评 '+ids.A.size+'/'+count+'　二评 '+ids.B.size+'/'+count+'　合分 '+ids.merged.size+'/'+count;
        update(label,count+ids.A.size+ids.B.size+ids.merged.size,detail);
      },
      submitting(){update('提交成绩',count*4,'等待 '+count+' 份回执');},
      verifying(){update('查回核对',count*5,'逐份核对本批 '+count+' 份');},
      saved(){
        update(write?'已核对':scope==='audit'?'已记录抽查结果':'已保存结果',size*units,'已处理 '+(base+size)+' / '+total+' 份');
        serial++; // Late completions of timed-out shards cannot move the meter.
      }
    };
  }
  return {begin,batch};
}
module.exports={taskProgress};
