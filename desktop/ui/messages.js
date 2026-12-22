'use strict';
// The renderer also reads logs from older workspaces. Show teacher-facing
// milestones only. Do not echo filenames, command output or the rubric as logs.
const teacherText=(()=>{
  function line(value){
    const s=String(value||'').trim();
    if(!s)return '';
    if(/^(已自动跳过|其余答卷均已|已归档半程抽查|沿用本轮已验证试评配置|本批领到|本批评分用时|连续两批超时|为避免排队|已按目标|本批评分超时，未提交。3 秒后|本次提交中|没有待核对|已核对进度|已停止|已记录作废原因|没有待核实|开始抽查已|已达到停批目标)/.test(s))return s.replace('停批目标','目标');
    if(/^已查回并逐份核对/.test(s))return s.replace('已查回并逐份核对','已逐份核对');
    if(s.includes('双通道通信通过'))return '评分服务已连接。';
    if(s.includes('合成图识图预检: ok=true'))return '模型正确读出了练习图。';
    if(/触发(短时)?限流/.test(s))return '评分请求太多，正在等待服务恢复。';
    if(/触发慢路对冲补派|尝试慢路对冲/.test(s))return '有一次评分较慢，正在尝试用空闲名额重试。';
    if(s.includes('提交未收到完整回执'))return '还不确定平台是否收到成绩，正在核对。';
    if(s.includes('无需重复回评'))return '已阅卷使用的标准没有变化。';
    if(s.includes('本批尚未提交，原始卷号'))return '有答卷需要看原图确认。本批没有提交。';
    if(s.includes('该卷为接手前'))return '这份答卷由其他人提交，请到智慧教育云核对。';
    if(/^复用已评缓存/.test(s))return '部分答卷之前已评完，已核实原图和评分要求没有变化。';
    const batch=s.match(/^回评第 (\d+) 批完成，纯评分耗时 ([\d.]+)/);
    if(batch)return '抽查第 '+batch[1]+' 批，用时 '+batch[2]+' 秒。';
    if(/^回评抽查完成|^抽查已全部完成/.test(s))return '抽查完成。请到「成绩与复核」查看原卷和分数。';
    if(/^(已保存 \d+ 份试评|试评完成 \d|本批已超过正式|使用相同的本机样卷|读取 \d+ 份试评样卷)/.test(s))return s;
    if(/^试评结束/.test(s))return '试评完成，未提交成绩。';
    if(/^按新细则独立回评/.test(s))return s.replace('按新细则独立回评','已按新标准重评');
    return '';
  }
  function problem(v){
    const s=String(v||'');
    const match=[
      [/429|710022004|限流|capacity_exceeded|rate limit/i,'评分请求太多。等一会儿再试，或调低并发数。'],
      [/unauthorized (?:image path|tool call)/i,'评分服务尝试读取未授权图片或调用违规工具，已拒收该路结果。'],
      [/抽查中断/,'已保存完成的抽查结果。请检查原图和评分服务，再点「开始或继续抽查」。'],
      [/登录校验|doubao login|not authenticated|unauthorized/i,'请到「账号与设置」重新扫码登录评分服务。'],
      [/未通过合成图|识图验证|图像判读能力/,'没能读出练习图。请检查账号、网络和可用额度，再点「测试识图」。'],
      [/未通过任何可用档位/,'同时评分测试没有通过。请检查网络和额度，将并发数改为 2 后再试。'],
      [/三评分数等距/,'三个不同分数间隔相同。请查看原卷，本批没有提交。'],
      [/评分员标记|无法判读/,'有答卷看不清或题号不符。本批未提交，请查看原图。'],
      [/回执|查回成绩不匹配|是否已提交|未入账|确认请求已发出/,'还不能确定平台是否收到正确的成绩。请先点「核对提交」，不要重复提交。'],
      [/评分超时，未提交|倒计时余量不足/,'评分时间不足，本批没有提交。请减少每批份数，核对进度后继续。'],
      [/尚未确认当前任务/,'请先回到原题，核对本题细则和给分规则。'],
      [/已进入抽查|抽查已启动/,'可直接更换抽查模型或规则。新配置用于正式续批前，请先试评。'],
      [/用 V|先查回|查回后|记录变化|重交/,'先点「核对提交」，再对照平台已阅清单。确认前请勿重复提交。'],
      [/用 M|输入 M|重试 M|变更回评/,'如有未完成的重评，请回原题点「按新标准重评」继续。'],
      [/用 R|输入 R/,'请先点「开始或继续抽查」。'],
      [/同一进度连续 3 次评分超时/,'同一进度连续 3 次评分超时，已停止。本批未提交，请先核对进度，再尝试减少每批份数。'],
      [/连续两批超时/,'两批都超时了，已停止。请核对进度，尝试减少每批份数。'],
      [/超时|timeout|aborted|socket|ECONN|network/i,'连接中断或等待时间太长。请检查网络，先核对已提交的成绩。'],
      [/未找到.*CLI|ENOENT|spawn /i,'没有找到需要的程序文件，请重新安装完整版本。'],
      [/json|packet-|Error:|schema|session|\b(?:HOLD|rc)=/i,'没有收到完整的评分结果。请检查服务登录和网络，再核对已阅份数。']
    ];
    return match.find(([pattern])=>pattern.test(s))?.[1]||s.replaceAll('Agent 拟定','请模型拟定').replaceAll('查回核对','核对提交').replaceAll('给分步长','每档分值')||'操作未完成，请先核对当前进度。';
  }
  function logView(logs,x,running){
    const items=logs.map(line).filter(Boolean).filter((s,i,a)=>!i||s!==a[i-1]);
    const last=x.lastRun;
    if(!running&&last?.ok){
      if(last.cancelled)items.push('已取消，保留原规则和成绩。');
      else if(last.mode==='probe')items.push('练习图测试完成。真实答卷用时还要看题目难度。');
      else if(last.mode==='check'&&!items.length)items.push('测试通过。请用本题答卷试评。');
      else if(last.mode==='recalculate'&&!items.some(s=>s.includes('无需重评')))items.push('已更新本题给分规则，并核对成绩。');
      else if(!items.length)items.push('操作完成。');
    }
    return items.length?items.map(s=>'<div>'+enc(s)+'</div>').join(''):
      '<div class="empty-log"><span class="tile-icon">'+I('clipboard-list')+'</span><h3>'+(running?'正在准备':last&&!last.ok?'已暂停':'等待开始')+'</h3><p class="sub">'+(running?'正在检查设置，请稍候。':last&&!last.ok?'先按上方提示处理。':'领到几份、用了多久、是否提交成功，都会显示在这里。')+'</p></div>';
  }
  const status=scoring.status;
  return {line,problem,logView,status};
})();
