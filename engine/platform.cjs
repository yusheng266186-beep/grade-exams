'use strict';
// iStudyWay (智慧教育云) CDP tab adapter: silent background execution (no bringToFront),
// native 1..30 batch/single read & submit, history check, read-only fetchImage, and teacher correction.
const { CHROMIUM_UA, resolveBrowser } = require('./browser.cjs');

async function onPaper(op, arg = {}) {
  let sent = false;
  const unavailable = '当前账号暂未开放同组评阅监控，或平台暂无统计数据。';
  const fail = message => {
    throw Object.assign(new Error(message), { local: true });
  };
  const requireOk = (ok, msg) => {
    if (!ok) fail(msg);
  };
  try {
    requireOk(location.origin === 'https://www.istudyway.com.cn' && location.pathname === '/zhihuiyun/readoverhomework/index.html', '请打开指定阅卷平台');
    let v;
    for (const el of document.querySelectorAll('*')) {
      for (let c = el.__vue__; c; c = c.$parent) {
        if (c.$options.methods?.getMarkingCont) {
          v = c;
          break;
        }
      }
      if (v) break;
    }
    requireOk(v?.http?.request, '未找到阅卷请求服务');
    const d = v.$data, m = v.$options.methods, urls = v.ajaxUrl?.rdurl;
    const block = () => d.blockList[d.blockListAct], q = () => d.questionVos[0];
    const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
    const hash = x => digest(new TextEncoder().encode(JSON.stringify(x)));
    const same = (a, b) => a != null && a !== '' && String(a) === String(b);
    const preview = op === 'preview' || (['locate','peerStats'].includes(op) && !arg.target);
    const { question, block: expectedBlock, maxScore, step } = preview
      ? { question: String(q()?.name ?? ''), block: String(block()?.blockName ?? ''), maxScore: Number(q()?.score), step: 0.5 }
      : arg.target || {};
    requireOk(question && expectedBlock && maxScore > 0 && [0.5, 1].includes(step), '缺少已配置的题目');
    const valid = score => typeof score === 'number' && Number.isInteger(score / step) && score >= 0 && score <= maxScore;

    function identity() {
      const b = block(), u = d.upMarkingResultJson;
      requireOk(b && same(b.blockName, expectedBlock) && d.questionVos.length === 1 && same(q().name, question) && same(q().score, maxScore) && q().paperTestId, '题块名、题号、满分不符或含多题，停止');
      requireOk(same(b.markingBlockId, u.fkMarkingBlockId) && same(b.fkPaperId || d.paperId, u.fkPaperId) && u.fkMarkingTeacherId && u.fkMarkingBlockAttrId, '考试和任务不匹配');
      return [u.fkPaperId, u.fkMarkingBlockId, u.fkMarkingBlockAttrId, u.fkMarkingTeacherId, q().paperTestId, u.fkSchoolId, u.type, d.markingMode, d.classid, u.markingWay, u.distributeWay].map(String);
    }

    const ids = identity(), scope = await hash(ids.slice(0, 2)), binding = await hash(ids);
    const u = op === 'peerStats' ? d.upMarkingResultJson : { ...d.upMarkingResultJson }, total = Number(block().totalCount);
    const check = () => {
      requireOk(JSON.stringify(ids) === JSON.stringify(identity()) && total === Number(block().totalCount) && Number.isInteger(total) && total > 0, '任务发生变化');
      requireOk((!arg.scope || scope === arg.scope) && (!arg.binding || binding === arg.binding), '考试、题目或教师已切换');
      requireOk(!d.multiPerson && !d.modal11, '请退出手动批量模式，回到普通单份页面');
    };
    check();

    if (op === 'peerStats') {
      // No dynamic endpoint or task method. These two reads run only in the bound paper tab.
      const progressPath = '/testpaper-customer-3.0/tpMarkingMonitor/findMarkingProgressList';
      const averagePath = '/testpaper-customer-3.0/tpMarkingMonitor/findTeacherAvgScoreByBlockAndType';
      const read = async (path, data) => {
        check();
        const url = new URL(path, location.href);
        const configured = urls?.[path.split('/').pop()];
        requireOk((path === progressPath || path === averagePath) && url.protocol === 'https:' &&
          url.origin === location.origin && url.href === location.origin + path &&
          (configured === undefined || configured === path || configured === url.href), '监控接口已变化，已停止读取。');
        let timer, rows;
        try {
          const request = v.http.request({ url: path, data });
          rows = !globalThis.setTimeout ? await request : await Promise.race([request, new Promise(resolve => {
            timer = setTimeout(() => resolve(null), 12000);
          })]);
        } catch { return null; }
        finally { if (timer !== undefined) clearTimeout(timer); }
        check();
        return Array.isArray(rows) && rows.length && rows.success !== 0 ? rows : null;
      };
      const number = x => typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x :
        typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x.trim()) && Number.isFinite(+x) ? +x : null;
      const count = x => Number.isSafeInteger(number(x)) ? number(x) : null;
      const label = (x, teacher = false) => {
        if (typeof x !== 'string') return '';
        const s = x.normalize('NFKC').trim();
        if (s.length > 80 || /[@<>]|账号|帐号|工号|手机|电话|邮箱|编号|学号|登录|密码|account|e-?mail|phone|user_?id|[0-9](?:\D*\d){6}/i.test(s)) return '';
        return !teacher || /^[\p{L}\p{M} ·•.'-]{1,32}$/u.test(s) ? s : '';
      };
      const key = (attr, type) => JSON.stringify([String(attr), String(type)]);
      const summarize = b => {
        const { completedCount, totalCount, teachers } = b;
        let sum = 0, weight = 0, sampleCount = 0;
        for (const t of teachers) if (t.avgScore !== null && t.completedCount > 0) {
          sum += t.avgScore * t.completedCount;
          weight += t.completedCount;
          sampleCount++;
        }
        const groupAvg = weight ? sum / weight : null;
        const myAvg = teachers.find(t => t.isMe)?.avgScore ?? null;
        return { completedCount, totalCount, percent: totalCount && completedCount !== null ? 100 * completedCount / totalCount : null,
          groupAvg, sampleCount, myAvg, delta: myAvg !== null && groupAvg !== null ? Number((myAvg - groupAvg).toFixed(12)) : null };
      };
      // Keep the join index in this document's JS heap only. Never return teacher IDs,
      // hashes, Vue objects or raw responses, even for a one-block lookup.
      const slot = Symbol.for('grade-exams.peer-index');
      const teacherKey = id => (typeof id === 'string' && id || Number.isFinite(id)) ? hash([binding, String(id)]) : null;
      const validId = id => Number.isSafeInteger(id) || (typeof id === 'string' && /^[\w-]{1,128}$/.test(id));
      const single = arg.blockAttrId !== undefined || arg.markingType !== undefined;
      let entries, index;
      if (single) {
        const cache = globalThis[slot];
        const entry = cache?.binding === binding && cache.byMode.get(key(arg.blockAttrId, arg.markingType));
        requireOk(entry, '请先刷新本题同组进度，再查看其他题块均分。');
        entries = [entry];
        index = 0;
      } else {
        const rows = await read(progressPath, { tableSuffix: u.tableSuffix ?? '', fkPaperId: u.fkPaperId, accordingFlag: 1 });
        if (!rows) return { unavailable: true, message: unavailable };
        entries = [];
        const byMode = new Map();
        for (const b of rows) for (const mode of Array.isArray(b?.typeList) ? b.typeList : []) {
          if (!validId(mode?.markingBlockAttrId) || ![1,2,3,4,'1','2','3','4'].includes(mode.type)) continue;
          const id = key(mode.markingBlockAttrId, mode.type);
          requireOk(!byMode.has(id), '平台题块数据重复，请稍后再试。');
          if (b.markingBlockId === u.fkMarkingBlockId && mode.markingBlockAttrId === u.fkMarkingBlockAttrId && mode.type === u.type)
            index = entries.length;
          const list = Array.isArray(mode.teacherList) ? mode.teacherList.filter(t => t && typeof t === 'object') : [];
          const block = {
            blockName: label(b.blockName), nickName: label(b.nickName), blockNum: count(b.blockNum) ?? label(b.blockNum),
            blockScore: number(b.blockScore), distributeWay: count(b.distributeWay),
            type: mode.type, markingBlockAttrId: mode.markingBlockAttrId,
            completedCount: count(mode.completedCount), totalCount: count(mode.totalCount),
            teachers: list.map(t => ({
              teacherName: label(t.teacherName, true) || '未署名', completedCount: count(t.completedCount),
              totalCount: count(t.totalCount), avgScore: null, isMe: same(t.fkMarkingTeacherId, u.fkMarkingTeacherId)
            }))
          };
          const keys = await Promise.all(list.map(t => teacherKey(t.fkMarkingTeacherId)));
          const entry = { block, keys };
          entries.push(entry);
          byMode.set(id, entry);
        }
        if (index === undefined) return { unavailable: true, message: unavailable };
        check();
        Object.defineProperty(globalThis, slot, { value: { binding, byMode }, configurable: true });
      }
      const { block: selected, keys } = entries[index];
      const averages = await read(averagePath, { tableSuffix: u.tableSuffix ?? '', paperId: u.fkPaperId,
        type: selected.type, markingBlockAttrId: selected.markingBlockAttrId });
      if (!averages && single) return { unavailable: true, message: unavailable };
      const scores = new Map();
      for (const r of averages || []) {
        const value = number(r?.avgScore);
        if (value === null || (selected.blockScore && value > selected.blockScore)) continue;
        const id = await teacherKey(r.markingTeacherId);
        if (id) scores.set(id, value);
      }
      check();
      const blocks = entries.map(e => e.block);
      blocks[index] = { ...selected, teachers: selected.teachers.map((t, i) => ({ ...t, avgScore: scores.get(keys[i]) ?? null })) };
      return { blocks, currentIndex: index, summaries: blocks.map(summarize),
        ...(!averages ? { message: '进度已同步，当前账号暂无可用的均分统计。' } : {}) };
    }

    const routes = {
      hasReadList: 'tpMarking/findCompletedTaskList',
      hasReadListInfo: 'tpMarking/findCompletedTaskContent',
      removeMarkingTask: 'tpBatchMarking/removeMarkingTask',
      getManyContent: 'tpBatchMarking/getBatchMarkingContent',
      uploadManyResult: 'tpBatchMarking/uploadMarkingResult',
      saveRepeatResult: 'tpMarking/saveRepeatResult',
      singleGet: 'tpMarking/getMarkingContent',
      singleSend: 'tpMarking/uploadMarkingResult',
    };
    const singleParams = () => ({
      fkPaperId: u.fkPaperId, fkSchoolId: u.fkSchoolId, fkMarkingTeacherId: u.fkMarkingTeacherId,
      fkMarkingBlockId: u.fkMarkingBlockId, fkMarkingBlockAttrId: u.fkMarkingBlockAttrId,
      distributeWay: u.distributeWay, markingWay: u.markingWay, tableSuffix: u.tableSuffix ?? '',
      type: u.type, markingMode: String(d.markingMode), teachClassId: d.classid,
    });

    function route(key) {
      check();
      const dest = '/testpaper-customer-3.0/' + routes[key];
      const value = key === 'singleGet' || key === 'singleSend'
        ? Object.values(urls).find(x => typeof x === 'string' && (x === dest || x === location.origin + dest))
        : urls[key];
      const url = new URL(value, location.href);
      requireOk(routes[key] && url.origin === location.origin && url.pathname === dest && !url.search && !url.hash, '平台接口已变化，已停止');
      return value;
    }

    const request = (key, data, extra = {}) => v.http.request({ url: route(key), data, ...extra });
    const rowId = id => {
      requireOk(id, '缺少答卷编号');
      return hash([scope, String(id)]);
    };

    async function history() {
      const r = await request('hasReadList', {
        userId: undefined, type: u.type, fkMarkingBlockId: u.fkMarkingBlockId,
        fkMarkingBlockAttrId: u.fkMarkingBlockAttrId, fkPaperId: u.fkPaperId,
        fkMarkingTeacherId: u.fkMarkingTeacherId, page: { currentPage: 1, showCount: op==='locate'&&arg.heartbeat ? 1 : 10000 }, tableSuffix: '',
      });
      check();
      const list = r?.list;
      requireOk(Array.isArray(list) && list.length <= total && total <= 10000, '已阅记录不完整');
      const marks = await Promise.all(list.map(async x => {
        requireOk(x.score != null && String(x.score).trim() !== '' && valid(Number(x.score)), '已阅记录有空分或异常分数');
        return { id: await rowId(x.fkPaperStudentId), score: Number(x.score) };
      }));
      requireOk(new Set(marks.map(o => o.id)).size === marks.length, '已阅记录有重复');
      const checksum = await hash([...marks].sort((x, y) => x.id.localeCompare(y.id)));
      return { list, meta: { scope, binding, total, count: marks.length, checksum, marks } };
    }

    if (op === 'locate') {
      if (arg.checkSession) await history();
      return { ready: true, binding, scope, visible: document.visibilityState === 'visible', focus: document.hasFocus() };
    }
    if (preview) {
      const { meta } = await history();
      const routeTitle = new URLSearchParams((location.hash || '').split('?')[1] || '').get('pageName');
      const exam = [d.examName, d.examinationName, d.paperName, routeTitle].find(s => typeof s === 'string' && s.trim());
      const features = Object.keys(routes).filter(k => { try { route(k); return true; } catch { return false; } });
      return {
        exam: exam?.trim().slice(0,120) || '',
        examKey: await hash([u.fkPaperId,u.fkMarkingTeacherId,u.fkSchoolId].map(String)),
        question, block: expectedBlock, maxScore, total, count: meta.count, binding, scope,
        hasHalfScores: meta.marks.some(o => !Number.isInteger(o.score)),
        batchMethods: ['getManyContent', 'suresubmitResult', 'uploadMarkingResult'].every(k => typeof m[k] === 'function'),
        routes: features, historyOpen: !!d.hisContShow,
      };
    }
    if (op === 'history' || op === 'info') return (await history()).meta;

    async function image(urlString) {
      const url = new URL(urlString, location.href);
      requireOk(url.protocol === 'https:' && /(^|\.)istudyway\.com\.cn$/i.test(url.hostname) && /\.(jpg|jpeg|png|webp)$/i.test(url.pathname), '答卷图片地址异常');
      let im;
      for (let attempt = 0; attempt < 2; attempt++) {
        im = new Image();
        im.crossOrigin = 'anonymous';
        im.src = url.href;
        try { await im.decode(); break; } catch (e) { if (attempt) throw e; }
      }
      const w = im.naturalWidth, h = im.naturalHeight;
      requireOk(w >= 160 && h >= 100 && w * h <= 6500000, '答卷尺寸异常');
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      cv.getContext('2d').drawImage(im, 0, 0);
      const png = cv.toDataURL('image/png');
      requireOk(png.length > 350 && png.length < 8000000, '图片不完整或过大');
      return png;
    }

    async function fetchDetailVerified(h, expectedScore) {
      const r = await request('hasReadListInfo', {
        userId: undefined, fkSchoolId: undefined, fkMarkingTaskDistributeId: h.markingTaskDistributeId,
        tableSuffix: '', markingMode: d.markingMode,
      });
      const a = r?.answerList?.[0];
      requireOk(
        same(h.markingTaskDistributeId, r?.fkMarkingTaskDistributeId) &&
        same(r.fkPaperStudentId, h.fkPaperStudentId) &&
        r.answerList?.length === 1 &&
        same(a.fkPaperTestId ?? a.paperTestId, q().paperTestId) &&
        same(a.score, expectedScore) &&
        Array.isArray(r?.originalAnswerPics) && r.originalAnswerPics.length >= 1,
        '平台答卷详情身份或原图状态异常'
      );
      return { r, a };
    }

    if (op === 'fetchImage') {
      const { list, meta } = await history(), i = meta.marks.findIndex(x => x.id === arg.id);
      requireOk(i >= 0, '未在平台已阅列表中找到该答卷');
      const { r } = await fetchDetailVerified(list[i], meta.marks[i].score);
      const pngs = await Promise.all(r.originalAnswerPics.map(imgUrl => image(imgUrl)));
      return { index: i + 1, score: meta.marks[i].score, pngs };
    }

    if (op === 'fetchImagesBatch') {
      const { list, meta } = await history();
      const byId = new Map(meta.marks.map((m, idx) => [m.id, { idx, h: list[idx], score: m.score }]));
      const idsReq = Array.isArray(arg.ids) ? arg.ids : [];
      const out = new Array(idsReq.length);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, idsReq.length) }, async () => {
          while (cursor < idsReq.length) {
            const k = cursor++;
            const id = idsReq[k];
            try {
              const hit = byId.get(id);
              requireOk(hit, '未在平台已阅列表中找到该答卷');
              const { r } = await fetchDetailVerified(hit.h, hit.score);
              const pngs = await Promise.all(r.originalAnswerPics.map(imgUrl => image(imgUrl)));
              out[k] = { ok: true, id, index: hit.idx + 1, score: hit.score, pngs };
            } catch (err) {
              out[k] = { ok: false, id, error: err?.message || '拉图失败' };
            }
          }
        })
      );
      return { items: out };
    }

    if (op === 'inspect' || op === 'correct') {
      const { list, meta } = await history(), i = meta.marks.findIndex(x => x.id === arg.id);
      requireOk(meta.count > 0 && meta.count === arg.count && total === arg.total && meta.checksum === arg.checksum && i >= 0 && meta.marks[i].score === arg.old, '平台原分或已阅记录已变化');
      const h = list[i];
      const { r, a } = await fetchDetailVerified(h, arg.old);
      requireOk(
        a.fkMarkingPaperRecordId && !r.collectionRecord && !r.complicatedTestCommitRecord &&
        !r.markingImageUrl && !a.isAiMarking && !r.tpMarkingPaperRecordVo?.some(o => o.markingImageUrl),
        '历史记录或批注状态异常'
      );
      const pngs = await Promise.all(r.originalAnswerPics.map(imgUrl => image(imgUrl)));
      const pageShas = await Promise.all(pngs.map(p => digest(Uint8Array.from(atob(p.split(',')[1]), x => x.charCodeAt(0)))));
      const shas = arg.shas ?? [arg.sha];
      requireOk(Array.isArray(shas) && shas[0] === arg.sha && pageShas.length === shas.length &&
        pageShas.every((s, idx) => s === shas[idx]), '答卷多页原图与本机记录不一致');
      if (op === 'inspect') return { index: i + 1, score: arg.old };
      const score = arg.score;
      requireOk(valid(score) && score !== arg.old && arg.confirmed === true, '需要教师明确裁定');
      const latest = (await history()).meta;
      requireOk(latest.count === arg.count && latest.checksum === arg.checksum, '核实期间成绩有变化');
      const body = {
        blockScore: score, recordId: null, collectionRecord: null, fkMarkingBlockId: u.fkMarkingBlockId,
        fkMarkingBlockAttrId: u.fkMarkingBlockAttrId, fkMarkingTeacherId: u.fkMarkingTeacherId, fkPaperId: u.fkPaperId,
        fkPaperStudentId: h.fkPaperStudentId, fkSchoolId: u.fkSchoolId, markingImageUrl: '',
        markingTaskDistributeId: h.markingTaskDistributeId, tableSuffix: u.tableSuffix, type: u.type,
        markingPaperRecordVoList: [{ markingPaperRecordId: a.fkMarkingPaperRecordId, score }], markingMode: d.markingMode,
      };
      sent = true;
      const resp = await request('saveRepeatResult', body, { noAuto: true });
      requireOk(Number(resp?.data?.success) === 1, '改分回执不明确，请查回');
      return { saved: true };
    }

    const slot = Symbol.for('grade-exams.api.lease');
    if (op === 'discard') {
      const match = v[slot]?.owner === arg.owner && v[slot]?.lease === arg.lease;
      if (match) delete v[slot];
      return { discarded: match };
    }

    const clean = () => {
      check();
      requireOk(
        !d.hisContShow && !d.isuping && (q().testScore === '' || q().testScore == null) && !d.gooderrType &&
        !d.upMarkingResultJson.recordId && !d.upMarkingResultJson.collectionRecord &&
        !d.upMarkingResultJson.complicatedTestFlag && !d.upMarkingResultJson.arbitrationFlag && !v.$refs?.drawChild?.getISup?.(),
        '请从无批注、无标记、未填分的普通单份页面启动'
      );
    };

    async function batch(key, n, body) {
      clean();
      const endpoint = route(key);
      let main, response, issued = false;
      const ctx = {
        upMarkingResultJson: { ...u }, multiPersonNum: n, markingMode: d.markingMode, classid: d.classid,
        blockList: [block()], blockListAct: 0, ajaxUrl: v.ajaxUrl, $set: (o, k, value) => { o[k] = value; },
        cancelQuest() {}, multiPertimer() {}, getManyContent() {}, $Modal: { info() {}, confirm() {} },
      };
      ctx.http = {
        request(opts) {
          const url = new URL(opts.url, location.href);
          if (url.pathname === '/zhjy-es-consumer/essysoperationlog/insertLog' && url.protocol === 'https:' && /(^|\.)istudyway\.com\.cn$/.test(url.hostname)) {
            return v.http.request(opts).catch(() => ({}));
          }
          clean();
          requireOk(!issued && opts.url === endpoint, '平台请求流程变化，已暂停');
          issued = true;
          if (key === 'getManyContent') requireOk(opts.data.batchMarkinNumber === n && same(opts.data.fkPaperId, u.fkPaperId) && same(opts.data.fkMarkingTeacherId, u.fkMarkingTeacherId), '领取参数异常');
          else requireOk(opts.data === body && Date.now() < arg.deadline, '提交参数异常或已超时');
          if (key === 'uploadManyResult') sent = true;
          main = v.http.request(opts).then(r => { response = r; return r; });
          return main;
        },
      };
      if (key === 'getManyContent') m.getManyContent.call(ctx);
      else m.uploadMarkingResult.call(ctx, body);
      requireOk(main, '未能确认请求已发出');
      await main;
      check();
      return response;
    }

    if (op === 'read') {
      clean();
      requireOk(Number.isInteger(arg.n) && arg.n >= 1 && arg.n <= 30, '批量设置须为 1 至 30 份');
      const { meta } = await history();
      requireOk(meta.count < total && arg.checksum === meta.checksum, '进度已变化或题块已完成');
      const n = arg.n, single = n === 1;
      const { lease: seconds, scoring, submit } = arg.timing || {};
      requireOk(seconds === (single ? 360 : 180) && scoring === seconds - 15 && submit === seconds - 10, '领卷限时设置异常');
      requireOk(n <= total - meta.count, '批次数超过剩余答卷');
      if (!single) requireOk(['getManyContent', 'uploadMarkingResult', 'suresubmitResult'].every(k => typeof m[k] === 'function'), '批量接口版本异常');
      for (const k of single ? ['singleGet', 'singleSend'] : ['getManyContent', 'uploadManyResult', 'removeMarkingTask']) route(k);
      if (v[slot] && Date.now() >= v[slot].expiresAt) delete v[slot];
      requireOk(!v[slot], '仍有未核对的批次。先查回再继续。');
      clean();
      if (arg.first && !single) {
        const reset = await request('removeMarkingTask', { tableSuffix: u.tableSuffix, fkMarkingBlockAttrId: u.fkMarkingBlockAttrId, fkMarkingTeacherId: u.fkMarkingTeacherId }, { noAuto: true });
        requireOk(reset?.data?.success != 0 && reset?.success != 0, '平台未允许切换批量任务');
      }
      const start = Date.now();
      const r = single ? await request('singleGet', singleParams(), { noAuto: true }) : await batch('getManyContent', n);
      const envelope = r?.data?.success != null ? r.data : r;
      const list = single ? [envelope?.data] : envelope?.data;
      requireOk(Number(envelope?.success) === 1 && list?.[0]?.content && Array.isArray(list) && list.length && list.length <= n && meta.count + list.length <= total, '未取得有效批次');
      const items = await Promise.all(list.map(async o => {
        const c = o.content, a = c?.answerList?.[0];
        requireOk(c?.markingTaskDistributeId && c.answerList?.length === 1 && a.paperStudentAnswerId && !a.lock && !o.completed && !o.gooderr && !c.collectionRecord && c.answerFiles?.length >= 1 && (!a.fkPaperTestId || same(a.fkPaperTestId, q().paperTestId)) && (!a.paperTestId || same(a.paperTestId, q().paperTestId)), '缺图、锁定、已标注、多小题或题号不符');
        const id = await rowId(c.fkPaperStudentId);
        const pngs = await Promise.all(c.answerFiles.map(imgUrl => image(imgUrl)));
        const fingerprint = await hash([binding, id, String(c.markingTaskDistributeId), String(a.paperStudentAnswerId), ...pngs]);
        return { id, fingerprint, pngs, c: { fkPaperStudentId: c.fkPaperStudentId, markingTaskDistributeId: c.markingTaskDistributeId, answerList: [{ paperStudentAnswerId: a.paperStudentAnswerId }] } };
      }));
      for (const values of [items.map(x => x.id), items.map(x => String(x.c.markingTaskDistributeId)), items.map(x => String(x.c.answerList[0].paperStudentAnswerId)), items.map(x => x.pngs.join('|'))]) {
        requireOk(new Set(values).size === list.length, '批内答卷、任务或图片重复');
      }
      clean();
      requireOk(!items.some(x => meta.marks.some(y => y.id === x.id)), '已阅答卷重复出现');
      const lease = crypto.randomUUID();
      v[slot] = { lease, binding, owner: arg.owner, start, expiresAt: start + seconds * 1000, submitBy: start + submit * 1000, n, single, meta, items: items.map(({ pngs, ...x }) => x) };
      return { lease, count: meta.count, expiresAt: v[slot].expiresAt, time: seconds - (Date.now() - start) / 1000, rows: items.map(({ c, ...row }) => row) };
    }

    if (op === 'submit') {
      clean();
      const b = v[slot];
      requireOk(b && b.owner === arg.owner && b.lease === arg.lease && b.binding === binding && b.meta.count === arg.start && b.items.length === arg.plan?.length, '批次失效');
      const { meta } = await history();
      requireOk(meta.checksum === b.meta.checksum && Date.now() < Math.min(arg.deadline, b.submitBy), '批阅进度变化或已超时');
      const multiPersonList = b.items.map(({ id, fingerprint, c }, i) => {
        const p = arg.plan[i];
        requireOk(p.id === id && p.fingerprint === fingerprint && valid(p.score), '答卷顺序、图片或得分不匹配');
        return { content: c, score: p.score, gooderr: '' };
      });
      let payload;
      if (b.single) {
        const { content: c, score } = multiPersonList[0];
        payload = [{
          ...singleParams(), markingTaskDistributeId: c.markingTaskDistributeId, fkPaperStudentId: c.fkPaperStudentId,
          markingBlockAttrId: 1, complicatedTestFlag: 0, arbitrationFlag: 0, blockScore: score, markingImageUrl: '',
          markingPaperRecordVoList: [{ fkPaperStudentAnswerId: c.answerList[0].paperStudentAnswerId, score }],
          tpComplicatedTestCommitRecord: null, collectionRecord: null, scoreGap: null, completedCount: 0, totalCount: 0,
        }];
      } else {
        m.suresubmitResult.call({
          multiPersonList, upMarkingResultJson: { ...u, completedCount: meta.count, totalCount: total },
          classid: d.classid, markingMode: d.markingMode, blockList: [block()], blockListAct: 0, uploadMarkingResult: arr => { payload = arr; },
        });
      }
      requireOk(
        payload?.length === b.items.length &&
        payload.every((x, i) => {
          const { content: c, score } = multiPersonList[i], a = x.markingPaperRecordVoList;
          return same(x.fkPaperStudentId, c.fkPaperStudentId) && same(x.markingTaskDistributeId, c.markingTaskDistributeId) &&
            same(x.fkPaperId, u.fkPaperId) && same(x.fkMarkingBlockId, u.fkMarkingBlockId) && same(x.fkMarkingTeacherId, u.fkMarkingTeacherId) &&
            x.blockScore === score && a?.length === 1 && same(a[0].fkPaperStudentAnswerId, c.answerList[0].paperStudentAnswerId) && a[0].score === score;
        }),
        '平台组包结果不一致'
      );
      requireOk(v[slot] === b && Date.now() < Math.min(arg.deadline, b.submitBy), '批次已使用');
      delete v[slot];
      clean();
      if (b.single) sent = true;
      const response = b.single ? await request('singleSend', payload[0], { noAuto: true }) : await batch('uploadManyResult', b.n, payload);
      const result = b.single ? (response?.data?.data ?? response?.data ?? response) : response;
      requireOk(Number(result?.success) === 1 && Number(result.completedCount) === meta.count + payload.length, '回执不明确，请核对，禁止重交');
      return { count: Number(result.completedCount) };
    }
    fail('未支持的接口操作');
  } catch (e) {
    if (op === 'peerStats') return { unavailable: true, message: e?.local ? e.message : unavailable };
    if(op==='locate'&&arg.heartbeat&&(e?.status===401||e?.response?.status===401||/登录已过期|请重新登录/.test(e?.message)))return {expired:true};
    return { notSent: (op === 'submit' || op === 'correct') && !sent, retryable: !e?.local, error: e?.local ? e.message : '平台请求失败或连接中断，请核对任务状态' };
  }
}

const source = onPaper.toString();
const wait = ms => new Promise(r => setTimeout(r, ms));
const allowed = url => /^https:\/\/www\.istudyway\.com\.cn\/zhihuiyun\/readoverhomework\/index\.html(?:[?#]|$)/.test(url);
const transport = msg => Object.assign(Error(msg), { transport: true });

async function socketClient(url) {
  const socket = new WebSocket(url);
  const jobs = new Map();
  let seq = 0;
  socket.addEventListener('message', e => {
    const msg = JSON.parse(e.data), job = jobs.get(msg.id);
    if (!job) return;
    clearTimeout(job.timer);
    jobs.delete(msg.id);
    if (msg.error) job.reject(transport('阅卷标签页已关闭或正在切换'));
    else job.resolve(msg.result);
  });
  socket.addEventListener('close', () => {
    for (const j of jobs.values()) { clearTimeout(j.timer); j.reject(transport('浏览器调试连接中断')); }
    jobs.clear();
  });
  function command(method, params = {}, sessionId, ms = 22000) {
    return new Promise((resolve, reject) => {
      if (socket.readyState !== 1) return reject(transport('浏览器调试连接中断'));
      const id = ++seq;
      const timer = setTimeout(() => { jobs.delete(id); reject(transport('浏览器响应超时')); }, ms);
      jobs.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ method, params, sessionId, id }));
    });
  }
  try {
    await new Promise((resolve, reject) => {
      const error = () => { clearTimeout(timer); reject(transport('连接失败，请核对阅卷专窗或调试授权')); };
      const timer = setTimeout(error, 60000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('close', error, { once: true });
      socket.addEventListener('error', error, { once: true });
    });
    if (!CHROMIUM_UA.test((await command('Browser.getVersion')).product)) throw Error('未能确认 Chromium 系浏览器');
    return { command, active: () => socket.readyState === 1, close: () => socket.close() };
  } catch (e) {
    socket.close();
    throw e;
  }
}

async function attach({ current = false } = {}) {
  let client = await socketClient(await resolveBrowser(current));
  let targetId, sid, closed = false, binding, scope;
  const forget = async id => {
    if (id && client.active()) await client.command('Target.detachFromTarget', { sessionId: id }, undefined, 1200).catch(() => {});
  };
  async function evaluate(session, op, arg, timeout) {
    const expression = '(' + source + ')(' + JSON.stringify(op) + ',' + JSON.stringify(arg) + ')';
    const r = await client.command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, silent: true }, session, timeout);
    if (r.exceptionDetails || !r.result?.value) throw transport('页面执行中断');
    const value = r.result.value;
    if (value.error) throw Object.assign(Error(value.error), { notSent: value.notSent === true, retryable: value.retryable === true });
    return value;
  }
  async function select(arg, initial) {
    let notified = false;
    const end = Date.now() + (initial ? 180000 : 9000);
    let reason = '未找到目标批阅页';
    while (!closed) {
      const pages = (await client.command('Target.getTargets', { filter: [{ type: 'page' }] })).targetInfos.filter(t => allowed(t.url));
      const usable = [];
      for (const t of pages) {
        let id;
        try {
          id = (await client.command('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId;
          const row = await evaluate(id, 'locate', { ...arg, checkSession: pages.length > 1 }, 4500);
          if (!row.ready) throw Error('阅卷页还未就绪');
          usable.push({ id, tab: t.targetId, visible: row.visible, focus: row.focus });
        } catch (e) {
          reason = e.message;
          await forget(id);
        }
      }
      if (usable.length) {
        const pinned = usable.find(p => p.tab === targetId);
        const active = usable.filter(p => p.focus);
        const front = usable.filter(p => p.visible);
        const hit = pinned || (usable.length === 1 ? usable[0] : active.length === 1 ? active[0] : front.length === 1 ? front[0] : null);
        for (const cand of usable) if (cand !== hit) await forget(cand.id);
        if (hit) { targetId = hit.tab; sid = hit.id; return; }
        reason = '有多个候选，请将正确题目切到前台';
      }
      if (!client.active()) throw transport('浏览器调试连接中断');
      if (Date.now() >= end) throw Error(reason + '。请在阅卷窗口打开已登录的目标题后再试');
      if (!notified) { console.log('等待阅卷页。' + reason + '。请登录并将目标题置于前台，程序会自动接入。'); notified = true; }
      await wait(1300);
    }
    throw Error('已断开');
  }
  async function page(op, arg = {}) {
    if (closed) throw Error('已断开');
    const params = { ...arg, scope: scope || arg.scope, binding: binding || arg.binding };
    const readOnly = ['info', 'history', 'preview', 'inspect', 'fetchImage', 'fetchImagesBatch'].includes(op);
    if (op === 'discard' && (!client.active() || !sid)) return { discarded: false };
    for (let attempt = 0; ; attempt++) {
      try {
        if (!client.active()) {
          if (current) throw Error('原窗口已断开。请重新连接或使用阅卷专窗');
          client = await socketClient(await resolveBrowser(false, false));
          sid = null;
        }
        if (!sid) await select(params, !binding && attempt === 0);
        // Silent background execution: never call Page.bringToFront.
        const r = await evaluate(sid, op, params);
        if (r.binding && r.scope) { binding = r.binding; scope = r.scope; }
        // Reconstruct png compatibility alias on Node side to halve CDP single-page payload size.
        if (op === 'fetchImage' && Array.isArray(r.pngs) && r.pngs.length && !r.png) r.png = r.pngs[0];
        if (op === 'read' && Array.isArray(r.rows)) {
          for (const row of r.rows) if (Array.isArray(row.pngs) && row.pngs.length && !row.png) row.png = row.pngs[0];
        }
        return r;
      } catch (e) {
        if (!readOnly || attempt >= 1 || (!e.transport && !e.retryable) || closed) throw e;
        console.log('连接暂时中断，重新核对当前教师和题目。');
        await forget(sid);
        sid = null;
        await wait(650);
      }
    }
  }
  return { page, close() { closed = true; client.close(); }, alive: () => !closed };
}

module.exports = attach;
// Desktop uses the same adapter inside a sandboxed, dedicated Chromium window.
module.exports.allowed = allowed;
module.exports.onPaper = onPaper;
