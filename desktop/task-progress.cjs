'use strict';
// Units are completed paper steps, never elapsed time. A group earns credit
// only after its response passes validation. A third rating delays the merge.
// Actual platform totals travel separately on the 'progress' channel.
function taskProgress(mode,notify){
  let scope,total,from=0,to=1,highest=0,previousTotal,doneBefore=0,serial=0,sequence=0;
  function report(percent,stage,detail,deadline=null,completed=0){
    highest=Math.max(highest,Math.min(99.9,Math.floor(percent*1000)/10));
    const data={percent:highest,stage,detail,deadline};
    if(scope==='audit'||scope==='revision'){
      // Only saved batches count towards the phase. In-flight ratings stay separate.
      const label=scope==='audit'?'已抽查':'已回评';
      data.detail=label+' '+completed+' / '+total+' 份'+(detail?' · '+detail:'');
      Object.assign(data,{phase:scope,completed,total});
    }
    notify('activity',data);
  }
  const fraction=done=>from+(to-from)*done/Math.max(1,total);
  function begin(kind,count,withAudit=false,completed=0){
    serial++; // Ignore late ratings from the previous phase or attempt.
    if(kind===scope&&kind==='grading'){
      // A retry resumes the remaining part of the original task.
      doneBefore=Math.max(0,previousTotal-count);
    }else{
      from=kind==='audit'&&scope==='grading'?to:0;
      to=withAudit ? .90 : 1;
      scope=kind;previousTotal=count;doneBefore=0;sequence=0;
    }
    total=previousTotal;
    const label={grading:'核对题目与细则',audit:'准备抽查',revision:'准备按新标准重评'}[kind];
    report(fraction(completed),label,kind==='grading'?'本次 '+count+' 份':'',null,completed);
  }
  function batch(offset,size){
    const seq=++serial,no=++sequence;
    const write=scope==='grading'&&mode!=='trial';
    const ratingStage='两次独立评分';
    const mergedUnits=4,units=mergedUnits+(write?2:1);
    const prefix=scope==='audit'?'抽查':scope==='revision'?'回评':mode==='trial'?'试评':'阅卷';
    const base=doneBefore+offset,tag=prefix+' · 第 '+no+' 批';
    const ids={A:new Set(),B:new Set(),C:new Set(),third:new Set(),merged:new Set()};
    let count=size,cached=0,deadline=null;
    function update(step,credits,detail,completed=base){
      if(seq!==serial)return;
      report(fraction(base+credits/units),tag+' · '+step,detail,deadline,completed);
    }
    const processed=n=>scope==='grading'?'已处理 '+n+' / '+total+' 份':'';
    update('读取答卷',0,processed(base));
    return {
      received(n,onlyBatch=false,until=null){
        if(seq!==serial)return;
        deadline=until;
        count=n;
        if(onlyBatch){size=n;total=n;}
        update(ratingStage,count,'本批 '+count+' 份');
      },
      rating(role,keys){
        if(role==='cache')cached=keys.length;
        for(const key of keys){
          if(role==='cache')for(const k of ['A','B','merged'])ids[k].add(key);
          else ids[role].add(key);
        }
        const third=ids.third.size-ids.C.size;
        const label=ids.merged.size===count?'核对得分':third>0?'第三次评分':ratingStage;
        const detail=third>0?'第三次评分 '+ids.C.size+' / '+ids.third.size+' 份':
          cached&&ids.merged.size===count?'已评完 '+count+' 份，其中 '+cached+' 份以前已评过':
          '第一次 '+ids.A.size+'/'+count+'　第二次 '+ids.B.size+'/'+count+'　评完 '+ids.merged.size+'/'+count;
        update(label,count+ids.A.size+ids.B.size+ids.merged.size,scope==='grading'?detail:'本批 '+detail);
      },
      submitting(){deadline=null;update('提交成绩',count*mergedUnits,'正在提交 '+count+' 份成绩');},
      verifying(){update('核对成绩',count*(mergedUnits+1),'逐份核对本批 '+count+' 份');},
      saved(){
        if(seq!==serial)return;
        deadline=null;
        update(write?'已核对':scope==='audit'?'已记录抽查结果':'已保存结果',size*units,processed(base+size),base+size);
        serial++; // Late completions of timed-out shards cannot move the meter.
      }
    };
  }
  function correction(done,count){
    report(done/Math.max(1,count),'重算成绩 · 核对改分',count?'已核对 '+done+' / '+count+' 份':'分数没有变化，正在保存新规则');
  }
  return {begin,batch,correction};
}
module.exports={taskProgress};
