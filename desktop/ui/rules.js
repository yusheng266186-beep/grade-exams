'use strict';
// Keep a draft separate from the autosaved job while the teacher tries examples.
const ruleEditor=(()=>{
  function current(){
    return {...scoring.defaults,...scoring.normalize(d().rows[0]?.mergeMode||C())};
  }
  function same(a,b){return JSON.stringify(scoring.mode(a))===JSON.stringify(scoring.mode(b));}
  function summary(c){
    const r=scoring.normalize(c);
    return ({balanced:'相差 1 分以内取高分，其余取平均分',average:'平均分',high:'取高分',low:'取低分',weighted:'高分占 '+r.highShare+'%'})[r.merge]+
      (['high','low'].includes(r.merge)?'':' · '+scoring.rounds.find(([v])=>v===r.rounding)[1]);
  }
  function explain(result,step,rule){
    if(!result||result.hold)return '';
    try{
      const p=scoring.fromRecord(result,step,rule);
      const source=p.extra?'最接近的两个分数是 ':'两次给分是 ';
      const method=p.weight===50?'取平均分':p.weight===100?'取高分':p.weight===0?'取低分':'高分占 '+p.weight+'%，低分占 '+(100-p.weight)+'%';
      return p.low===p.high?(p.extra?'最接近的两次':'两次')+'都给了 '+p.score+' 分。':
        source+p.low+' 分和 '+p.high+' 分。'+method+'，得 '+p.raw+' 分'+
        (p.score===p.raw?'。':'，'+scoring.rounds.find(([v])=>v===scoring.normalize(rule).rounding)[1]+'后得 '+p.score+' 分。');
    }catch{return '';}
  }
  function open(){
    if(busy()||sample())return;
    const data=d(),previous=current(),existing=!!data.checked,step=J().step;
    const c={...scoring.defaults,...C()};
    const select=(key,name,values)=>`<label class="field"><span>${name}</span><select data-rule="${key}">${values.map(([v,t])=>`<option value="${v}" ${v===c[key]?'selected':''}>${t}</option>`).join('')}</select></label>`;
    const number=(k,name,v,min,max,inc)=>controls.quantity(name,'rule.'+k,`<input data-rule="${k}" type="number" value="${v}" min="${min}" max="${max}" step="${inc}">`);
    const upper=Math.min(9,J().maxScore||10),lower=Math.max(0,upper-1);
    const body=`<div class="rule-form">
      <div class="grid rule-row">${select('merge','两次评分不同时',scoring.methods)}${select('rounding','有小数时，每 '+step+' 分一档',scoring.rounds)}</div>
      <div class="grid rule-share" id="shareRow">${number('highShare','高分占比（%）',c.highShare,0,100,1)}<div><h3 id="lowShare"></h3><small>按分数高低分配，与先后顺序无关。</small></div></div>
      <div class="example"><div class="spread"><h3>试算一下</h3><small>改示例不会改成绩</small></div>
        <div class="grid three">${number('first','第一次（分）',lower,0,J().maxScore,step)}${number('second','第二次（分）',upper,0,J().maxScore,step)}<div class="rule-value"><small>最后给分</small><strong id="exampleScore"></strong></div></div>
        <p id="exampleText" role="status"></p></div>
      <div class="grid">${select('sentinel','同一步相差至少 2 分',[['third','再独立评一次'],['flag','标记为必查']])}
        ${select('thirdPair','第三次评分后，最接近的两次',[['average','取平均分'],['same','沿用上面的取分方法']])}</div>
      <small>总分相差超过 2 分，一定会再评一次。三个不同分数间隔相同时暂停，请老师核对。${existing?'已有成绩，加评条件保持不变。':''}</small>
      <div id="ruleImpact" aria-live="polite"></div></div>`;
    dialog('给分规则',body,btn('resetRule',existing?'恢复原规则':'恢复默认','','quiet')+'<span class="grow"></span>'+btn('close','取消')+btn('saveRule',existing?'核对重算结果':'保存规则','check','primary'),'rule-editor');
    const el=k=>modal.querySelector('[data-rule="'+k+'"]'),saveButton=$('[data-cmd="saveRule"]');
    el('sentinel').disabled=existing;
    function refresh(){
      for(const k of ['merge','rounding','thirdPair','sentinel'])c[k]=el(k).value;
      const weighted=c.merge==='weighted';
      $('#shareRow').hidden=!weighted;
      if(weighted)c.highShare=el('highShare').valueAsNumber;
      else if(!el('highShare').validity.valid||el('highShare').value==='')c.highShare=60;
      $('#lowShare').textContent=Number.isInteger(c.highShare)&&c.highShare>=0&&c.highShare<=100?'低分占 '+(100-c.highShare)+'%':'请填写有效占比';
      const a=el('first').valueAsNumber,b=el('second').valueAsNumber;
      const valid=[el('first'),el('second')].every(n=>n.value!==''&&n.validity.valid);
      const output=$('#exampleText'),score=$('#exampleScore'),impact=$('#ruleImpact');
      saveButton.disabled=true;score.textContent='—';impact.innerHTML='';
      try{
        const mode=scoring.mode(c);
        if(!valid)output.textContent='示例请填 0 到 '+J().maxScore+' 之间的分数，每 '+step+' 分一档。';
        else if(Math.abs(a-b)>2)output.textContent='分差超过 2 分，需要第三次评分。';
        else{
          const result={a:{total:a},b:{total:b}};
          score.textContent=scoring.fromRecord(result,step,mode).score+' 分';
          output.textContent=explain(result,step,mode);
        }
        if(existing){
          const changed=!same(previous,mode);
          saveButton.textContent=changed?'核对重算结果':'保留原规则';
          const rows=changed?data.rows.map(r=>[enc(r.label),r.score,scoring.fromRecord(r.result,step,mode).score]).filter(r=>r[1]!==r[2]):[];
          const blocked=data.pendingCount||data.revision||data.audit?.rows.some(r=>r.teacher||['未开始','已送评'].includes(r.status)||r.status.includes('核实'));
          impact.innerHTML=`<h3>已阅 ${data.checked} 份，${rows.length} 份分数会变化</h3>
            <small>${blocked?'有未完成的操作或老师定分，目前只可试算。':'只用本机已有评分试算。下一步会核对成绩，再次确认才会生效。'}</small>
            ${rows.length?table(['答卷','原分','按新规则'],rows,'compact rule-diffs'):''}`;
          if(changed&&blocked)return;
        }else impact.innerHTML='<small>本题的试评、正式评分和抽查都使用这套规则。</small>';
        saveButton.disabled=false;
      }catch(error){output.textContent=error.message;}
    }
    modal.querySelector('.rule-form').oninput=refresh;
    $('[data-cmd="resetRule"]').onclick=e=>{
      e.stopPropagation();
      const base=existing?previous:scoring.defaults;
      for(const k of Object.keys(scoring.defaults))el(k).value=base[k];
      if(!existing)el('sentinel').value='third';
      controls.refresh(modal);refresh();
    };
    saveButton.onclick=async e=>{
      e.stopPropagation();if(saveButton.disabled||busy())return;
      const rules={...scoring.defaults,...scoring.normalize(c),sentinel:c.sentinel};
      const changed=existing&&!same(previous,rules);
      if(changed){
        state.ruleProposal=rules;
        return ask('recalculate').catch(err=>{state.ruleProposal=null;toast(err.message);});
      }
      Object.assign(C(),rules);dirty();close();render();toast('已保存本题的给分规则。');
    };
    controls.refresh(modal);refresh();
  }
  return {open,summary,explain,currentProposal:scoring.normalize};
})();
