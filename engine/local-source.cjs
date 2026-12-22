'use strict';
// Local image directory paper source (offline/local grading mode).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { hash } = require('./policy.cjs');

function localSource(dir, job) {
  const papers = path.resolve(dir, '../papers');
  const names = fs.readdirSync(papers, { withFileTypes: true }).filter(x => !x.name.startsWith('.'));
  if (!names.length || names.some(x => !x.isFile() || !/^[a-z0-9][-_a-z0-9]*\.(png|jpe?g)$/i.test(x.name))) {
    throw Error('papers 只接受匿名编号的 PNG、JPG 文件，每份一张');
  }
  const scope = hash(JSON.stringify(['local', job.exam, job.block, job.question]));

  function original(name) {
    const f = path.join(papers, name);
    if (!fs.lstatSync(f).isFile() || fs.statSync(f).size > 5900000) throw Error('文件过大或不是普通文件');
    const data = fs.readFileSync(f);
    if (data.length < 250 || (!data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && data.readUInt16BE(0) !== 0xffd8)) {
      throw Error('图片格式异常');
    }
    return data;
  }

  const rows = names.map(o => o.name).sort().map(name => ({ name, id: hash(scope + '|' + name), sha: hash(original(name)) }));
  if (new Set(rows.map(r => r.sha)).size !== rows.length) throw Error('发现重复图片，暂停核对');
  const binding = hash(JSON.stringify([scope, rows]));
  const file = path.join(dir, scope + '-local.json');
  const fromDisk = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { binding, marks: [] });
  const state = fromDisk();
  if (state.binding !== binding) throw Error('本地图片清单已变，不得混用上次记录');

  const history = () => {
    const stored = fromDisk();
    if (
      stored.binding !== binding ||
      JSON.stringify(stored.marks) !== JSON.stringify(state.marks) ||
      stored.marks.length > rows.length ||
      !stored.marks.every((x, i) => x.id === rows[i].id && x.name === rows[i].name && valid(x.score))
    ) {
      throw Error('本地记录已变或写入不完整，请先核实');
    }
    const marks = stored.marks.map(({ id, score }) => ({ id, score }));
    return {
      binding,
      scope,
      marks,
      total: rows.length,
      count: marks.length,
      checksum: hash(JSON.stringify([...marks].sort((x, y) => x.id.localeCompare(y.id)))),
    };
  };

  const persist = () => {
    fs.writeFileSync(file + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600, flush: true });
    fs.renameSync(file + '.tmp', file);
    const csv = path.join(dir, scope + '-scores.csv');
    const output = 'filename,score\r\n' + state.marks.map(x => x.name + ',' + x.score + '\r\n').join('');
    fs.writeFileSync(csv + '.tmp', output, { mode: 0o600, flush: true });
    fs.renameSync(csv + '.tmp', csv);
    if (fs.readFileSync(csv, 'utf8') !== output) throw Error('本地分数表未能核对');
  };

  const read = r => {
    const data = original(r.name);
    if (hash(data) !== r.sha) throw Error('原图变动');
    return 'data:image/' + (data[0] === 0x89 ? 'png' : 'jpeg') + ';base64,' + data.toString('base64');
  };
  const valid = s => typeof s === 'number' && Number.isInteger(s / job.step) && s >= 0 && s <= job.maxScore;
  let lease;

  async function page(op, arg = {}) {
    const h = history();
    if ((arg.scope && arg.scope !== scope) || (arg.binding && arg.binding !== binding)) throw Error('本地任务身份不符');
    if (['info', 'history'].includes(op)) return h;
    if (op === 'discard') {
      if (lease?.id === arg.lease) lease = null;
      return {};
    }
    if (op === 'read') {
      if (arg.checksum !== h.checksum || lease) throw Error('已有在手批次或进度变化');
      const group = rows.slice(h.count, h.count + arg.n);
      const images = group.map(r => ({ id: r.id, fingerprint: hash(binding + r.id + r.sha), png: read(r) }));
      lease = { id: crypto.randomUUID(), group, images };
      return { lease: lease.id, rows: images, count: h.count, time: require('./timing.cjs').timing(arg.n).lease };
    }
    if (op === 'submit') {
      if (!lease || lease.id !== arg.lease || h.count !== arg.start || Date.now() >= arg.deadline || arg.plan.length !== lease.group.length) {
        throw Error('本地批次失效');
      }
      const records = lease.group.map((r, i) => {
        read(r);
        const p = arg.plan[i];
        if (!valid(p.score) || r.id !== p.id || r.sha !== p.sha || p.fingerprint !== lease.images[i].fingerprint) {
          throw Error('分数或答卷不一致');
        }
        return { id: r.id, name: r.name, score: p.score };
      });
      lease = null;
      state.marks.push(...records);
      persist();
      return history();
    }
    if (op === 'inspect' || op === 'correct') {
      const i = rows.findIndex(r => r.id === arg.id);
      if (i < 0 || h.checksum !== arg.checksum || rows[i].sha !== arg.sha || h.marks[i]?.id !== arg.id || h.marks[i]?.score !== arg.old) {
        throw Error('原卷或成绩已变');
      }
      read(rows[i]);
      if (op === 'inspect') return { index: i + 1, score: arg.old };
      if (arg.confirmed !== true || !valid(arg.score)) throw Error('缺少有效裁定');
      state.marks[i].score = arg.score;
      persist();
      return { saved: true };
    }
    throw Error('未知操作');
  }

  return { page, close() {}, alive: () => true };
}

module.exports = localSource;
