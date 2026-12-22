'use strict';
// Keep a draft separate from the autosaved job while the teacher tries examples.
const ruleEditor=(()=>{
  function scale(){return d().legacyScale?null:J().maxScore;}
  function thresholds(){
    const limits=J().criteria?.map(x=>x.points);
    const th=scoring.questionThresholds(scale(),limits);
    return {thirdGap:th.thirdGap,itemText:scoring.itemText(th,limits),auditText:scoring.itemText(th,limits,'单项分差达到 ')};
  }
  function current(){
    const rule=d().rows.findLast(r=>!r.teacher)?.mergeMode||C();
    return {...scoring.defaults,...scoring.normalize(scoring.isSingle(rule)?undefined:rule)};
  }
  function same(a,b){return JSON.stringify(scoring.mode(a))===JSON.stringify(scoring.mode(b));}
  function summary(c){
    if(scoring.isSingle(c))return '请重新选择双评规则';
    const r=scoring.normalize(c);
    return ({balanced:'按分差取分',average:'取平均分',high:'取高分',low:'取低分',weighted:'高分占 '+r.highShare+'%'})[r.merge]+
      (['high','low'].includes(r.merge)?'':' · '+scoring.rounds.find(([v])=>v===r.rounding)[1]);
  }
  function explain(result,step,rule){
    if(!result)return '';
    if(result.hold)return result.errorReason||'分数暂时无法确定，请对照原卷核对。';
    if(scoring.historical(rule,result))return scoring.describeHistory(rule,result);
    try{
      const p=scoring.fromRecord(result,step,rule,scale());
      const source=p.extra?'最接近的两个分数是 ':'两次给分是 ';
      const method=p.weight===50?'取平均分':p.weight===100?'取高分':p.weight===0?'取低分':'高分占 '+p.weight+'%，低分占 '+(100-p.weight)+'%';
      return p.low===p.high?(p.extra?'最接近的两次':'两次')+'都给了 '+p.score+' 分。':
        source+p.low+' 分和 '+p.high+' 分。'+method+'，得 '+p.raw+' 分'+
        (p.score===p.raw?'。':'，'+scoring.rounds.find(([v])=>v===scoring.normalize(rule).rounding)[1]+'后得 '+p.score+' 分。');
    }catch{return '';}
  }
  function open(audit=false){
    if(busy()||sample())return;
    if(audit&&scoring.isSingle(C()))return toast('请先重新选择批阅给分规则。');
    const data=d(),previous=current(),legacy=data.legacySingle;
    const existing=!audit&&!!data.checked&&!legacy,step=J().step;
    const eligible=data.rows.filter(r=>!r.teacher);
    const skipped=data.rows.length-eligible.length;
    const changesRule=mode=>eligible.some(r=>!same(r.mergeMode,mode));
    const maxScore=scale(),{thirdGap,itemText,auditText}=thresholds();
    const methods=scoring.methods.map(([v,t])=>[v,v==='balanced'?scoring.balancedLabel(maxScore):t]);
    const c={...scoring.defaults,...C(),...(audit&&C().auditRule||{})};
    const select=(key,name,values)=>`<label class="field"><span>${name}</span><select data-rule="${key}">${values.map(([v,t])=>`<option value="${v}" ${v===c[key]?'selected':''}>${t}</option>`).join('')}</select></label>`;
    const number=(k,name,v,min,max,inc)=>controls.quantity(name,'rule.'+k,`<input data-rule="${k}" type="number" value="${v}" min="${min}" max="${max}" step="${inc}">`);
    const upper=Math.min(9,J().maxScore||10),lower=Math.max(0,upper-1);
    const body=`<div class="rule-form">
      ${audit?`<div class="grid audit-choice">${number('rate','普通卷抽查比例（%）',C().rate,1,100,1)}
          <label class="row"><input type="checkbox" id="followFormal" ${C().auditRule?'':'checked'}>沿用批阅给分规则</label></div>
          <small>零分卷、评了三次的卷和${auditText}的卷全部检查。其余答卷按设定比例 分层随机抽取，每个有普通卷的分数段至少抽 1 份。</small>
          <div class="source-note" id="linkedSummary">跟随批阅设置。${enc(scoring.describe(C(),step,maxScore))}取消勾选后可单独设置。</div>`:''}
      <div id="ruleDetails">
      <div class="grid rule-row">${select('merge','两次评分不同时',methods)}${select('rounding','有小数时，每 '+step+' 分一档',scoring.rounds)}</div>
      ${legacy?'<p class="warn">已有历史单评成绩。保存双评规则后，请按新标准重评。保存设置不会改分。</p>':''}
      <div class="grid rule-share" id="shareRow">${number('highShare','高分占比（%）',c.highShare,0,100,1)}<div><h3 id="lowShare"></h3><small>按分数高低分配，与先后顺序无关。</small></div></div>
      <div class="example"><div class="spread"><h3>试算一下</h3><small>改示例不会改成绩</small></div>
        <div class="grid three">${number('first','第一次（分）',lower,0,J().maxScore,step)}${number('second','第二次（分）',upper,0,J().maxScore,step)}<div class="rule-value"><small>最后给分</small><strong id="exampleScore"></strong></div></div>
        <p id="exampleText" role="status"></p></div>
      <div class="grid">${select('sentinel',itemText,[['third','再独立评一次'],['flag',audit?'提醒老师核实':'标记为必查']])}
        ${select('thirdPair','第三次评分后，最接近的两次',[['average','取平均分'],['same','沿用上面的取分方法']])}</div>
      <small>总分相差超过 ${thirdGap} 分，一定会再评一次。三个不同分数间隔相同时暂停，请老师核对。${existing?'更改加评条件只用于后续批阅。':''}</small>
      </div><div id="ruleImpact" aria-live="polite"></div></div>`;
    dialog(audit?'抽查给分规则':'批阅给分规则',body,btn('resetRule',audit?'恢复默认':existing?'恢复原规则':'恢复默认','','quiet')+'<span class="grow"></span>'+btn('close','取消')+(existing?btn('futureRule','仅用于后续批阅'):'')+btn('saveRule',audit?'保存抽查设置':existing?'核对重算结果':'保存规则','check','primary'),'rule-editor');
    const el=k=>modal.querySelector('[data-rule="'+k+'"]'),saveButton=$('[data-cmd="saveRule"]');
    const future=$('[data-cmd="futureRule"]');
    function refresh(){
      if(future)future.disabled=true;
      const impact=$('#ruleImpact');
      saveButton.disabled=true;impact.innerHTML='';
      if(audit){
        const linked=$('#followFormal').checked;
        $('#ruleDetails').hidden=linked;$('#linkedSummary').hidden=!linked;
        const rate=el('rate').valueAsNumber;
        if(!Number.isInteger(rate)||rate<1||rate>100){
          impact.textContent='抽查比例请填 1 到 100 之间的整数。';return;
        }
        impact.innerHTML='<small>下次抽查使用。只保存设置，不会开始抽查或修改正式成绩。</small>';
        if(linked){saveButton.disabled=false;return;}
      }
      for(const k of ['merge','rounding','thirdPair','sentinel'])c[k]=el(k).value;
      const weighted=c.merge==='weighted';
      $('#shareRow').hidden=!weighted;
      if(weighted)c.highShare=el('highShare').valueAsNumber;
      else if(!el('highShare').validity.valid||el('highShare').value==='')c.highShare=60;
      $('#lowShare').textContent=Number.isInteger(c.highShare)&&c.highShare>=0&&c.highShare<=100?'低分占 '+(100-c.highShare)+'%':'请填写有效占比';
      const a=el('first').valueAsNumber,b=el('second').valueAsNumber;
      const valid=[el('first'),el('second')].every(n=>n.value!==''&&n.validity.valid);
      const output=$('#exampleText'),score=$('#exampleScore');
      score.textContent='—';
      try{
        const mode=scoring.mode(c);
        if(!valid)output.textContent='示例请填 0 到 '+J().maxScore+' 之间的分数，每 '+step+' 分一档。';
        else if(Math.abs(a-b)>thirdGap)output.textContent='分差超过 '+thirdGap+' 分，需要第三次评分。';
        else{
          const result={a:{total:a},b:{total:b}};
          score.textContent=scoring.fromRecord(result,step,mode,maxScore).score+' 分';
          output.textContent=explain(result,step,mode);
        }
        if(existing){
          const changed=changesRule(mode);
          future.disabled=!!(data.pendingCount||data.teacherPending||data.revision||data.needsVerification);
          saveButton.textContent=changed?'核对重算结果':'保存规则';
          const rows=changed?eligible.filter(r=>!same(r.mergeMode,mode)).map(r=>[enc(r.label),r.score,scoring.fromRecord(r.result,step,mode,maxScore).score]).filter(r=>r[1]!==r[2]):[];
          const blocked=future.disabled;
          impact.innerHTML=`<h3>已阅 ${data.checked} 份，${rows.length} 份分数会变化</h3>
            ${skipped?'<small>已自动跳过 '+skipped+' 份老师已定分的答卷，保留老师原定分。</small>':''}
            <small>${blocked?'请先核对提交或完成上次操作，目前只可试算。':'只用本机已有评分试算。下一步会核对成绩，再次确认才会生效。'}</small>
            ${rows.length?table(['答卷','原分','按新规则'],rows,'compact rule-diffs'):''}`;
          if(blocked)return;
          if(c.sentinel!==C().sentinel){
            impact.textContent='加评条件已变。请点「仅用于后续批阅」，通过试评后续批。要更新旧卷，可另选「按新标准重评」。';
            return;
          }
          if(!eligible.length)impact.textContent='全部答卷均由老师定分，无需重算。新设置只用于后续批阅。';
        }else if(!audit)impact.innerHTML='<small>试评和正式评分按此规则计算。'+(C().auditRule?'抽查使用单独设置的规则。':'抽查跟随此规则，也可以单独设置。')+'</small>';
        saveButton.disabled=false;
      }catch(error){output.textContent=error.message;}
    }
    modal.querySelector('.rule-form').oninput=e=>{
      const changesLayout=e.target===el('merge')||e.target.id==='followFormal';
      const top=changesLayout&&!calm()?modal.getBoundingClientRect().top:null;
      const last=$('#exampleScore').textContent;
      refresh();
      if(top!==null){
        const delta=top-modal.getBoundingClientRect().top;
        if(delta)viewMotion.move(modal,{translate:'0 '+delta+'px'},{translate:'0 0'},192);
      }
      if(last!==$('#exampleScore').textContent)viewMotion.feedback($('#exampleScore'));
    };
    $('[data-cmd="resetRule"]').onclick=e=>{
      e.stopPropagation();
      if(audit){$('#followFormal').checked=true;el('rate').value=25;}
      const base=existing?previous:audit?C():scoring.defaults;
      for(const k of Object.keys(scoring.defaults))el(k).value=base[k];
      el('sentinel').value=existing||audit?C().sentinel:'third';
      controls.refresh(modal);refresh();
    };
    const apply=async e=>{
      e.stopPropagation();if(e.currentTarget.disabled||busy())return;
      if(audit){
        C().rate=el('rate').valueAsNumber;
        C().auditRule=$('#followFormal').checked?null:{...scoring.normalize(c),sentinel:c.sentinel};
        dirty();close();render();toast('下次抽查按新设置执行。正式成绩不变。');return;
      }
      const rules={...scoring.defaults,...scoring.normalize(c),sentinel:c.sentinel};
      const changed=existing&&e.currentTarget===saveButton&&changesRule(rules);
      if(changed){
        state.ruleProposal=rules;
        return ask('recalculate').catch(err=>{state.ruleProposal=null;toast(err.message);});
      }
      if(scoring.isSingle(C().auditRule))C().auditRule=null;
      Object.assign(C(),rules);dirty();close();render();toast('已保存本题的给分规则。');
    };
    saveButton.onclick=apply;
    if(future)future.onclick=apply;
    controls.refresh(modal);refresh();
  }
  return {open,summary,explain,scale,thresholds,currentProposal:scoring.normalize};
})();
