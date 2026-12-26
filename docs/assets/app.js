import { esc, renderMD, streamTo, parseJSONLoose } from './markdown.js?v=20261227-kb30';
import { CHUNK_CONFIG, buildParentChildChunks, aggregateParentHits } from './chunker.js?v=20261227-kb30';
import { isStaticDemoHost, streamDemoLLM } from './demo-llm.js?v=20261227-kb30';
import {
  DIAG_WELCOME,
  DIAG_SYSTEM,
  QC_SYSTEM,
  PHM_SYSTEM,
  MKT_SAMPLES,
  MKT_SYSTEM,
  COPY_SYSTEM,
  RAG_SYSTEM,
  PAT_SYSTEM,
  AB_QUESTIONS,
  AB_V1,
  AB_V2,
  AB_JUDGE
} from './prompts.js?v=20261227-kb30';

const DATA_VERSION = 'v6';
const STATIC_DEMO = isStaticDemoHost(window.location.hostname);
const dataUrl = p => `${p}?v=${DATA_VERSION}`;
const BUSY_BUTTONS = ['diagSend', 'qcGen', 'phmAI', 'mktRun', 'copyRun', 'ragSend', 'patRun', 'abRun'];

const VIEW_META = {
  rd: '研发与 RAG · 浏览器本地 BGE 父子切块向量检索 + 专利交底书初稿',
  eval: '效果验证 · RAG 检索对比、PHM 离线评估与 Prompt A/B 实验',
  prod: '生产制造 · 设备故障多轮诊断、质检报告与 48h 合成时序看板',
  mkt: '市场营销 · 客户询盘结构化 JSON 分级与三渠道文案生成'
};

if (STATIC_DEMO) {
  const dot = document.getElementById('runtimeDot');
  const txt = document.getElementById('runtimeText');
  if (dot) dot.classList.add('demo');
  if (txt) txt.textContent = 'Pages 演示版（本地检索真实）';
}

let busyCount = 0;

function setBusy(delta) {
  busyCount = Math.max(0, busyCount + delta);
  const disable = busyCount > 0;
  for (const id of BUSY_BUTTONS) {
    const el = document.getElementById(id);
    if (el) el.disabled = disable;
  }
}

async function streamLLM({ messages, onDelta, signal, jsonMode }) {
  if (STATIC_DEMO) {
    return streamDemoLLM({ messages, onDelta, signal, jsonMode });
  }
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, jsonMode: Boolean(jsonMode) }),
    signal
  });

  if (!res.ok) {
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json().catch(() => null);
      throw new Error(data?.error || `请求失败（HTTP ${res.status}）`);
    }
    if (res.status === 404 || res.status === 405) {
      return streamDemoLLM({ messages, onDelta, signal, jsonMode });
    }
    throw new Error(`请求失败（HTTP ${res.status}）`);
  }

  if (!res.body) {
    throw new Error('响应流为空');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';

  const consumeLine = raw => {
    const line = raw.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return;
    }
    const delta = chunk?.choices?.[0]?.delta;
    if (delta?.content) {
      full += delta.content;
      if (onDelta) onDelta(delta.content);
    }
    if (delta?.refusal && onDelta) {
      onDelta('\n[模型拒答]');
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) consumeLine(line);
  }
  buf += decoder.decode();
  if (buf.trim()) consumeLine(buf);
  return full;
}

function formatError(err) {
  return err?.message || String(err || '调用失败');
}

/* ============ Tab ============ */
let wantEmbedder = true;
function switchTab(tabId) {
  document.querySelectorAll('nav button[data-tab]').forEach(b => {
    const active = b.dataset.tab === tabId;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tabs').forEach(t => {
    const active = t.id === 'tab-' + tabId;
    t.classList.toggle('active', active);
    t.hidden = !active;
  });
  const sub = document.getElementById('viewSub');
  if (sub && VIEW_META[tabId]) sub.textContent = VIEW_META[tabId];
  if (tabId === 'rd' || tabId === 'eval') {
    wantEmbedder = true;
    if (kbLoaded) ensureEmbedder();
  }
}

document.querySelectorAll('nav button[data-tab]').forEach(btn => {
  btn.onclick = () => switchTab(btn.dataset.tab);
});
document.querySelectorAll('[data-jump-tab]').forEach(btn => {
  btn.onclick = () => switchTab(btn.dataset.jumpTab);
});

function updateRailDetents(hitCount, refused) {
  document.querySelectorAll('#ragRail .detent-key').forEach(btn => {
    const key = btn.dataset.key;
    if (key === 'gate') {
      btn.classList.toggle('is-filled', Boolean(refused));
    } else {
      const n = Number(key);
      btn.classList.toggle('is-filled', !refused && n >= 1 && n <= hitCount);
    }
  });
}

document.querySelectorAll('#ragRail .detent-key').forEach(btn => {
  btn.onclick = () => {
    const key = btn.dataset.key;
    const target = key === 'gate'
      ? document.querySelector('#ragCites .ref-block.is-refused')
      : document.querySelector(`#ragCites .ref-block[data-cite-idx="${key}"]`);
    if (!target) return;
    document.querySelectorAll('#ragCites .ref-block.is-active').forEach(el => el.classList.remove('is-active'));
    target.classList.add('is-active');
    target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
});

/* ============ 对话渲染 ============ */
function pushMsg(box, role, text) {
  const div = document.createElement('div');
  div.className = 'msg ' + (role === 'user' ? 'user' : 'assistant');
  const r = document.createElement('div');
  r.className = 'role';
  r.textContent = role === 'user' ? '我' : 'AI';
  const b = document.createElement('div');
  b.className = 'bubble';
  const body = document.createElement('div');
  body.className = 'md' + (role === 'user' ? ' plain' : '');
  body.innerHTML = role === 'user' ? esc(text || '') : renderMD(text || '');
  b.appendChild(body);
  div.appendChild(r);
  div.appendChild(b);
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  b.$body = body;
  return b;
}

/* ============ 生产①：故障诊断 ============ */
const diagMsgs = document.getElementById('diagMsgs');
let diagHistory = [];
let diagController = null;
pushMsg(diagMsgs, 'assistant', DIAG_WELCOME);
document.querySelectorAll('[data-fill-diag]').forEach(b => {
  b.onclick = () => {
    document.getElementById('diagInput').value = b.dataset.fillDiag;
  };
});
document.getElementById('diagClear').onclick = () => {
  if (diagController) diagController.abort();
  diagHistory = [];
  diagMsgs.innerHTML = '';
  pushMsg(diagMsgs, 'assistant', DIAG_WELCOME);
};

async function sendDiag() {
  const input = document.getElementById('diagInput');
  const text = input.value.trim();
  if (!text || busyCount > 0) return;
  input.value = '';
  pushMsg(diagMsgs, 'user', text);
  diagHistory.push({ role: 'user', content: text });
  const bubble = pushMsg(diagMsgs, 'assistant', '');
  const cursor = document.createElement('span');
  cursor.className = 'cursor';
  bubble.appendChild(cursor);
  const stream = streamTo(bubble.$body, () => { diagMsgs.scrollTop = diagMsgs.scrollHeight; });
  document.getElementById('diagSend').style.display = 'none';
  document.getElementById('diagStop').style.display = '';
  diagController = new AbortController();
  setBusy(1);
  try {
    const messages = [
      { role: 'system', content: DIAG_SYSTEM },
      ...diagHistory.slice(-12)
    ];
    const full = await streamLLM({ messages, onDelta: t => stream.push(t), signal: diagController.signal });
    stream.flush();
    diagHistory.push({ role: 'assistant', content: full });
  } catch (err) {
    if (err?.name === 'AbortError') {
      stream.push('\n\n[已停止生成]');
      stream.flush();
    } else {
      const e = document.createElement('span');
      e.className = 'error';
      e.textContent = formatError(err);
      bubble.appendChild(e);
    }
  } finally {
    cursor.remove();
    setBusy(-1);
    diagController = null;
    document.getElementById('diagSend').style.display = '';
    document.getElementById('diagStop').style.display = 'none';
    diagMsgs.scrollTop = diagMsgs.scrollHeight;
  }
}
document.getElementById('diagSend').onclick = sendDiag;
document.getElementById('diagInput').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendDiag();
  }
});
document.getElementById('diagStop').onclick = () => diagController && diagController.abort();

/* ============ 生产②：质检报告 ============ */
let qcController = null;
document.getElementById('qcGen').onclick = async () => {
  if (busyCount > 0) return;
  const f = {
    batch: document.getElementById('qcBatch').value.trim(),
    count: document.getElementById('qcCount').value.trim(),
    defects: document.getElementById('qcDefects').value.trim(),
    note: document.getElementById('qcNote').value.trim()
  };
  const out = document.getElementById('qcReport');
  if (!f.batch || !f.defects) {
    out.textContent = '请至少填写批次号与缺陷记录。';
    return;
  }
  out.innerHTML = '';
  const stream = streamTo(out);
  document.getElementById('qcGen').style.display = 'none';
  document.getElementById('qcStop').style.display = '';
  qcController = new AbortController();
  setBusy(1);
  try {
    const userPrompt =
      '根据以下检测数据生成结构化质检报告：\n【批次/产品】' + f.batch +
      '\n【检测范围】' + f.count + '\n【缺陷记录】\n' + f.defects +
      '\n【其他说明】' + (f.note || '无') +
      '\n\n报告结构：一、批次判定（合格/让步接收/返工/报废，附依据）；二、缺陷统计分析（数量、占比、分布规律）；三、可能原因分析（结合趋势信息）；四、处置与改进建议（含复检要求）。语气正式。';
    const messages = [
      { role: 'system', content: QC_SYSTEM },
      { role: 'user', content: userPrompt }
    ];
    await streamLLM({ messages, signal: qcController.signal, onDelta: t => stream.push(t) });
    stream.flush();
  } catch (err) {
    stream.push('\n\n' + (err?.name === 'AbortError' ? '[已停止生成]' : formatError(err)));
    stream.flush();
  } finally {
    setBusy(-1);
    qcController = null;
    document.getElementById('qcGen').style.display = '';
    document.getElementById('qcStop').style.display = 'none';
  }
};
document.getElementById('qcStop').onclick = () => qcController && qcController.abort();

/* ============ 生产③：预测性维护 ============ */
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rnd = mulberry32(20261203);
const HOURS = 48;
const THRESH_VIB = 4.5;
const THRESH_TEMP = 68;
const vib = [];
const temp = [];
for (let i = 0; i < HOURS; i++) {
  const p = i / (HOURS - 1);
  vib.push(2.2 + p * 2.6 + (rnd() - 0.5) * 0.7 + (i > 38 ? 1.1 : 0));
  temp.push(54 + p * 12 + (rnd() - 0.5) * 3 + (i > 42 ? 5 : 0));
}

function drawChart(svgId, data, threshold, unit) {
  const svg = document.getElementById(svgId);
  const W = 460, H = 160, padL = 38, padB = 24, padT = 10, padR = 10;
  const max = Math.max(...data, threshold) * 1.12;
  const min = Math.min(...data) * 0.9;
  const X = i => padL + i * (W - padL - padR) / (data.length - 1);
  const Y = v => padT + (H - padT - padB) * (1 - (v - min) / (max - min));
  let s = `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#cfc7b7"/>`;
  s += `<line x1="${padL}" y1="${Y(threshold)}" x2="${W - padR}" y2="${Y(threshold)}" stroke="#a62f1a" stroke-dasharray="5 4"/>`;
  s += `<text x="2" y="${Y(threshold) + 4}" font-size="10" fill="#a62f1a">${threshold}</text>`;
  s += `<polyline points="${data.map((v, i) => `${X(i)},${Y(v)}`).join(' ')}" fill="none" stroke="#1b1e23" stroke-width="2"/>`;
  data.forEach((v, i) => {
    if (v >= threshold) s += `<circle cx="${X(i)}" cy="${Y(v)}" r="3.5" fill="#a62f1a"/>`;
  });
  s += `<text x="2" y="${padT + 8}" font-size="10" fill="#5e5a51">${max.toFixed(1)}</text>`;
  s += `<text x="2" y="${H - padB}" font-size="10" fill="#5e5a51">${min.toFixed(1)}</text>`;
  s += `<text x="${W - padR - 30}" y="${H - 6}" font-size="10" fill="#5e5a51">${unit}</text>`;
  s += `<text x="${padL - 4}" y="${H - 6}" font-size="10" fill="#5e5a51">0h</text>`;
  s += `<text x="${W / 2 - 12}" y="${H - 6}" font-size="10" fill="#5e5a51">24h</text>`;
  s += `<text x="${W - padR - 16}" y="${H - 6}" font-size="10" fill="#5e5a51">48h</text>`;
  svg.innerHTML = s;
}

drawChart('svgVib', vib, THRESH_VIB, 'mm/s');
drawChart('svgTemp', temp, THRESH_TEMP, '℃');
document.getElementById('phmVib').textContent = vib[vib.length - 1].toFixed(2);
document.getElementById('phmTemp').textContent = temp[temp.length - 1].toFixed(1);

const alerts = [];
if (vib[vib.length - 1] >= THRESH_VIB) {
  alerts.push({ level: 'crit', text: `主轴振动 ${vib[vib.length - 1].toFixed(2)} mm/s，超阈值 4.5，近 10h 持续上行，疑似轴承磨损。` });
}
if (temp[temp.length - 1] >= THRESH_TEMP) {
  alerts.push({ level: 'crit', text: `主轴温度 ${temp[temp.length - 1].toFixed(1)} ℃，超阈值 68。` });
} else if (temp[temp.length - 1] >= 60) {
  alerts.push({ level: 'warn', text: `主轴温度 ${temp[temp.length - 1].toFixed(1)} ℃，进入预警区间 60–68。` });
}
const alertBox = document.getElementById('phmAlerts');
if (!alerts.length) alertBox.innerHTML = '<div class="alert-item">当前无告警，设备运行正常。</div>';
alerts.forEach(a => {
  const d = document.createElement('div');
  d.className = 'alert-item' + (a.level === 'crit' ? ' crit' : '');
  d.textContent = '⚠ ' + a.text;
  alertBox.appendChild(d);
});

(function computeRul() {
  const n = 14;
  const tail = vib.slice(-n);
  const xs = tail.map((_, i) => i);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = tail.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => {
    num += (x - mx) * (tail[i] - my);
    den += (x - mx) * (x - mx);
  });
  const k = num / den;
  const limit = 7.1;
  const cur = tail[n - 1];
  const hours = k > 0.05 ? Math.max(0, (limit - cur) / k) : Infinity;
  const el = document.getElementById('phmRul');
  el.textContent = hours === Infinity ? '趋势平稳' : `约 ${hours.toFixed(1)} h`;
  el.style.color = (hours !== Infinity && hours < 12) ? 'var(--danger)' : 'var(--text)';
})();

let phmController = null;
document.getElementById('phmAI').onclick = async () => {
  if (busyCount > 0) return;
  const out = document.getElementById('phmReport');
  out.innerHTML = '';
  const stream = streamTo(out);
  document.getElementById('phmAI').style.display = 'none';
  document.getElementById('phmStop').style.display = '';
  phmController = new AbortController();
  setBusy(1);
  try {
    const userPrompt =
      '预测性维护数据（CNC 主轴，48h 每 1h 采样，末 12h）：\n' +
      '振动 mm/s（预警阈值 4.5 / 停机线 7.1）：' + vib.slice(-12).map(v => v.toFixed(2)).join(', ') + '\n' +
      '温度 ℃（预警 60 / 告警 68）：' + temp.slice(-12).map(v => v.toFixed(1)).join(', ') + '\n' +
      '当前告警：' + (alerts.map(a => a.text).join('\n') || '无') + '\n' +
      '外推趋势：末 14h 振动线性上行，距停机线 7.1 mm/s 约 ' + document.getElementById('phmRul').textContent + '。';
    const messages = [
      { role: 'system', content: PHM_SYSTEM },
      { role: 'user', content: userPrompt }
    ];
    await streamLLM({ messages, signal: phmController.signal, onDelta: t => stream.push(t) });
    stream.flush();
  } catch (err) {
    stream.push('\n\n' + (err?.name === 'AbortError' ? '[已停止生成]' : formatError(err)));
    stream.flush();
  } finally {
    setBusy(-1);
    phmController = null;
    document.getElementById('phmAI').style.display = '';
    document.getElementById('phmStop').style.display = 'none';
  }
};
document.getElementById('phmStop').onclick = () => phmController && phmController.abort();

/* ============ 营销①：询盘分级 ============ */
let mktIdx = 0;
document.getElementById('mktSample').onclick = () => {
  mktIdx = (mktIdx + 1) % MKT_SAMPLES.length;
  document.getElementById('mktInput').value = MKT_SAMPLES[mktIdx];
  document.getElementById('mktResult').innerHTML = '<span style="color:var(--muted)">已切换示例，点击「分析并结构化」</span>';
};

document.getElementById('mktRun').onclick = async () => {
  if (busyCount > 0) return;
  const txt = document.getElementById('mktInput').value.trim();
  const box = document.getElementById('mktResult');
  if (!txt) return;
  box.innerHTML = '<span class="hint">分析中…</span>';
  setBusy(1);
  try {
    const messages = [
      { role: 'system', content: MKT_SYSTEM },
      { role: 'user', content: '询盘原文：\n' + txt }
    ];
    const raw = await streamLLM({ messages, jsonMode: true });
    let data;
    try {
      data = parseJSONLoose(raw);
    } catch {
      box.innerHTML = `<pre class="report" style="white-space:pre-wrap;font-family:ui-monospace,Consolas,monospace;font-size:12.5px">${esc(raw)}</pre><div class="hint">JSON 解析失败，已原样展示。</div>`;
      return;
    }
    const lv = String(data.level || '').toUpperCase();
    const cls = lv === 'A' ? 'a' : lv === 'B' ? 'b' : 'c';
    box.innerHTML =
      `<div style="margin-bottom:8px"><span class="pill ${cls}">${esc(lv || '?')} 级客户</span>` +
      `<span style="font-size:12.5px;color:var(--muted)">${esc(data.level_reason || '')}</span></div>` +
      '<div class="kv">' +
      `<div class="k">意向产品</div><div>${esc(data.product || '—')}</div>` +
      `<div class="k">规格要求</div><div>${esc(data.spec || '—')}</div>` +
      `<div class="k">数量</div><div>${esc(data.qty || '—')}</div>` +
      `<div class="k">交期</div><div>${esc(data.delivery || '—')}</div>` +
      `<div class="k">价格条款</div><div>${esc(data.price_terms || '—')}</div>` +
      `<div class="k">信息缺口</div><div>${esc((data.missing || []).join('；') || '无')}</div>` +
      `<div class="k">跟进动作</div><div>${esc((data.actions || []).join('；') || '—')}</div>` +
      '</div>' +
      `<div class="note" style="margin-top:12px">建议话术：${esc(data.reply || '—')}</div>`;
  } catch (err) {
    box.innerHTML = `<span style="color:var(--danger)">${esc(formatError(err))}</span>`;
  } finally {
    setBusy(-1);
  }
};

/* ============ 营销②：多渠道文案 ============ */
let copyController = null;
document.getElementById('copyRun').onclick = async () => {
  if (busyCount > 0) return;
  const txt = document.getElementById('copyInput').value.trim();
  const out = document.getElementById('copyOut');
  if (!txt) return;
  out.innerHTML = '';
  const stream = streamTo(out);
  document.getElementById('copyRun').style.display = 'none';
  document.getElementById('copyStop').style.display = '';
  copyController = new AbortController();
  setBusy(1);
  try {
    const messages = [
      { role: 'system', content: COPY_SYSTEM },
      { role: 'user', content: '产品与卖点：' + txt }
    ];
    await streamLLM({ messages, signal: copyController.signal, onDelta: t => stream.push(t) });
    stream.flush();
  } catch (err) {
    stream.push('\n\n' + (err?.name === 'AbortError' ? '[已停止生成]' : formatError(err)));
    stream.flush();
  } finally {
    setBusy(-1);
    copyController = null;
    document.getElementById('copyRun').style.display = '';
    document.getElementById('copyStop').style.display = 'none';
  }
};
document.getElementById('copyStop').onclick = () => copyController && copyController.abort();

/* ============ 研发①：RAG ============ */
let KB = [];
let KB_CHUNKS = [];
let kbFilterTag = 'all';
let kbLoaded = false;
const ragMsgs = document.getElementById('ragMsgs');

function renderKbEmptyState() {
  const citeBox = document.getElementById('ragCites');
  if (!citeBox) return;
  const prodDocs = KB.filter(d => (d.tags || []).includes('生产'));
  const rdDocs = KB.filter(d => (d.tags || []).includes('研发'));
  const mktDocs = KB.filter(d => (d.tags || []).includes('营销'));
  const chunkCountByParent = new Map();
  for (const c of KB_CHUNKS) {
    chunkCountByParent.set(c.parentId, (chunkCountByParent.get(c.parentId) || 0) + 1);
  }
  const catalogItems = KB.map(d => {
    const tag = (d.tags && d.tags[0]) || '通用';
    const cnt = chunkCountByParent.get(d.id) || 1;
    return `<div class="kb-cat-item"><span class="kb-cat-tag">${esc(tag)}</span><span class="kb-cat-title">${esc(d.title)}</span><span class="kb-cat-cnt">${cnt}块</span></div>`;
  }).join('');
  citeBox.innerHTML =
    `<div class="ref-block is-empty">` +
    `<div class="empty-title">当前已索引知识库（${KB.length} 篇父文档 / ${KB_CHUNKS.length} 个子块）</div>` +
    `<div class="empty-list">` +
    `<span><b>生产 ${prodDocs.length}</b> · 刀具、主轴、液压、质检、点检、切削液、夹具、报警、SPC、MES…</span>` +
    `<span><b>研发 ${rdDocs.length}</b> · 热处理、挤压、专利、CAM、选型、CMM、氧化、NPI、DFM</span>` +
    `<span><b>营销 ${mktDocs.length}</b> · 客诉、询盘、打样、ECN、包装、SAT 交付、报价成本</span>` +
    `</div>` +
    `<details class="kb-catalog"><summary>展开查看全部 ${KB.length} 篇知识库目录</summary><div class="kb-cat-list">${catalogItems}</div></details>` +
    `<div class="empty-tip">点击左侧「一键试问」，中缝编号标尺会同步点亮对应引用与 0.45 拒答闸门。</div>` +
    `</div>`;
}

fetch(dataUrl('data/kb.json'))
  .then(r => r.json())
  .then(j => {
    KB = j.docs || [];
    KB_CHUNKS = buildParentChildChunks(KB).children;
    kbLoaded = true;
    const specIdx = document.getElementById('specIndex');
    if (specIdx) specIdx.innerHTML = `INDEX <b>${KB.length} 父 / ${KB_CHUNKS.length} 子</b>`;
    document.querySelectorAll('#kbFilter button').forEach(btn => {
      const tag = btn.dataset.tag;
      const n = tag === 'all' ? KB.length : KB.filter(d => (d.tags || []).includes(tag)).length;
      btn.textContent = tag === 'all' ? `全部 (${n})` : `${tag} (${n})`;
    });
    renderKbEmptyState();
    pushMsg(ragMsgs, 'assistant', `知识库已加载：${KB.length} 篇父文档 / ${KB_CHUNKS.length} 个子块（父子切块，覆盖生产/研发/质量/MES/交付/营销规范）。提问先用子块精准检索，再回填完整父文档生成回答并标注引用。`);
    if (wantEmbedder) ensureEmbedder();
  })
  .catch(() => {
    pushMsg(ragMsgs, 'assistant', '知识库加载失败：请通过 HTTP 服务访问页面。');
  });

document.querySelectorAll('#kbFilter button').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#kbFilter button').forEach(x => x.classList.toggle('on', x === b));
    kbFilterTag = b.dataset.tag;
  };
});

const QUERY_PREFIX = '为这个句子生成表示以用于检索相关文章：';
const VEC_MIN_SCORE = 0.45; // shortcut: 基于 BGE 经验分界，扩充域外拒答集后可做 ROC 精调
const VEC_CACHE_KEY = 'kb_child_vecs_v3';
let embedder = null;
let docVectors = null;
let embedderState = 'idle';
let embedderPromise = null;

function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

function kbFingerprint() {
  return DATA_VERSION + '|pc:' + CHUNK_CONFIG.maxChars + ':' + CHUNK_CONFIG.overlapSentences + ':' + KB_CHUNKS.length + '|' + KB.map(d => `${d.id}:${d.text.length}`).join(',');
}

function readCachedVectors(fp) {
  try {
    const raw = localStorage.getItem(VEC_CACHE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (obj && obj.fp === fp && Array.isArray(obj.vecs) && obj.vecs.length === KB_CHUNKS.length) return obj.vecs;
  } catch { /* ignore storage errors */ }
  return null;
}

function writeCachedVectors(fp, vecs) {
  try {
    localStorage.setItem(VEC_CACHE_KEY, JSON.stringify({ fp, vecs }));
  } catch { /* ignore storage errors */ }
}

function ensureEmbedder() {
  if (embedderPromise) return embedderPromise;
  embedderPromise = initEmbedder();
  return embedderPromise;
}

async function initEmbedder() {
  const status = document.getElementById('embedStatus');
  embedderState = 'loading';
  if (status) status.textContent = '正在加载向量运行库…';
  try {
    const { pipeline, env } = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js');
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = new URL('models/', window.location.href).pathname;
    if (status) status.textContent = '正在加载本地语义向量模型…';
    embedder = await pipeline('feature-extraction', 'bge-small-zh-v1.5', { dtype: 'q8' });
    const fp = kbFingerprint();
    let docVecs = readCachedVectors(fp);
    if (!docVecs) {
      docVecs = [];
      for (let i = 0; i < KB_CHUNKS.length; i++) {
        if (status) status.textContent = `正在向量化子块 ${i + 1}/${KB_CHUNKS.length}…`;
        const t = await embedder(KB_CHUNKS[i].embedText, { pooling: 'cls', normalize: true });
        docVecs.push(Array.from(t.data, x => Math.round(x * 1e5) / 1e5));
      }
      writeCachedVectors(fp, docVecs);
    }
    docVectors = docVecs;
    embedderState = 'ready';
    if (status) status.textContent = `向量检索就绪 · ${KB.length} 篇父文档 / ${KB_CHUNKS.length} 个子块（父子切块）`;
  } catch (err) {
    embedderState = 'failed';
    if (status) status.textContent = '向量模型加载失败，已回退关键词检索';
    console.error('embedder init failed:', err);
  }
}

async function retrieveMulti(query, topN) {
  const top = topN || 3;
  if (embedderState === 'idle' && kbLoaded) ensureEmbedder();
  if (embedderState === 'ready' && embedder && docVectors) {
    try {
      const qt = await embedder(QUERY_PREFIX + query, { pooling: 'cls', normalize: true });
      const qv = Array.from(qt.data);
      const scored = docVectors.map((v, childIdx) => {
        const chunk = KB_CHUNKS[childIdx];
        const tagOk = kbFilterTag === 'all' || chunk.tags.includes(kbFilterTag);
        return { parentIdx: chunk.parentIdx, childIdx, score: tagOk ? cosine(v, qv) : -1, mode: 'vector' };
      }).filter(x => x.score >= VEC_MIN_SCORE);
      return aggregateParentHits(scored, top);
    } catch (err) {
      console.error('vector retrieve failed, fallback to keyword:', err);
    }
  }
  const tokens = [];
  for (let i = 0; i < query.length - 1; i++) {
    const g = query.slice(i, i + 2);
    if (/^[\u4e00-\u9fa5]{2}$/.test(g)) tokens.push(g);
  }
  const scored = KB_CHUNKS.map((chunk, childIdx) => {
    let score = 0;
    for (const t of tokens) score += (chunk.text.split(t).length - 1) + (chunk.title.includes(t) ? 2 : 0);
    return { parentIdx: chunk.parentIdx, childIdx, score, mode: 'keyword' };
  }).filter(x => {
    const chunk = KB_CHUNKS[x.childIdx];
    const tagOk = kbFilterTag === 'all' || chunk.tags.includes(kbFilterTag);
    return x.score > 0 && tagOk;
  });
  return aggregateParentHits(scored, top);
}

let ragController = null;
document.getElementById('ragSend').onclick = async () => {
  if (!kbLoaded || busyCount > 0) return;
  const input = document.getElementById('ragInput');
  const q = input.value.trim();
  if (!q) return;
  input.value = '';
  pushMsg(ragMsgs, 'user', q);
  updateRailDetents(0, false);
  const hits = await retrieveMulti(q, 3);
  const citeBox = document.getElementById('ragCites');
  citeBox.innerHTML = '';
  if (!hits.length) {
    updateRailDetents(0, true);
    citeBox.innerHTML = `<div class="ref-block is-refused">未检索到相关子块（低于相似度阈值 ${VEC_MIN_SCORE}、被分类过滤或超出知识库范围），已触发 0.45 拒答闸门。</div>`;
  } else {
    updateRailDetents(hits.length, false);
    hits.forEach((h, i) => {
      const parent = KB[h.parentIdx];
      const child = KB_CHUNKS[h.childIdx];
      const d = document.createElement('div');
      d.className = 'ref-block';
      d.dataset.citeIdx = String(i + 1);
      const scoreText = h.mode === 'vector' ? `cosine ${h.score.toFixed(4)}` : `keyword ${h.score}`;
      const snippet = child.text.length > 120 ? child.text.slice(0, 120) + '…' : child.text;
      d.innerHTML =
        `<div class="ref-block-head"><b><span class="ref-key">[${i + 1}]</span>${esc(parent.title)}</b><span class="ref-sub">子块 ${child.chunkIdx + 1}/${child.chunkTotal}</span></div>` +
        `<div>${esc(snippet)}</div>` +
        `<div class="ref-block-foot"><span>${scoreText}</span><span>已回填父文档</span></div>`;
      citeBox.appendChild(d);
    });
  }
  const bubble = pushMsg(ragMsgs, 'assistant', '');
  const cursor = document.createElement('span');
  cursor.className = 'cursor';
  bubble.appendChild(cursor);
  const stream = streamTo(bubble.$body, () => { ragMsgs.scrollTop = ragMsgs.scrollHeight; });
  document.getElementById('ragSend').style.display = 'none';
  document.getElementById('ragStop').style.display = '';
  ragController = new AbortController();
  setBusy(1);
  try {
    const ctx = hits.length
      ? hits.map((h, i) => `【资料${i + 1}】${KB[h.parentIdx].title}\n${KB[h.parentIdx].text}`).join('\n\n')
      : '（无命中资料）';
    const messages = [
      { role: 'system', content: RAG_SYSTEM },
      { role: 'user', content: `参考资料：\n${ctx}\n\n问题：${q}` }
    ];
    await streamLLM({ messages, signal: ragController.signal, onDelta: t => stream.push(t) });
    stream.flush();
  } catch (err) {
    if (err?.name === 'AbortError') {
      stream.push('\n\n[已停止生成]');
      stream.flush();
    } else {
      const e = document.createElement('span');
      e.className = 'error';
      e.textContent = formatError(err);
      bubble.appendChild(e);
    }
  } finally {
    cursor.remove();
    setBusy(-1);
    ragController = null;
    document.getElementById('ragSend').style.display = '';
    document.getElementById('ragStop').style.display = 'none';
    ragMsgs.scrollTop = ragMsgs.scrollHeight;
  }
};
document.querySelectorAll('[data-fill-rag]').forEach(btn => {
  btn.onclick = () => {
    const input = document.getElementById('ragInput');
    if (input) input.value = btn.dataset.fillRag;
    document.getElementById('ragSend').click();
  };
});
document.getElementById('ragInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    document.getElementById('ragSend').click();
  }
});
document.getElementById('ragStop').onclick = () => ragController && ragController.abort();

/* ============ 研发②：专利交底书 ============ */
let patController = null;
document.getElementById('patRun').onclick = async () => {
  if (busyCount > 0) return;
  const txt = document.getElementById('patInput').value.trim();
  const out = document.getElementById('patOut');
  if (!txt) return;
  out.innerHTML = '';
  const stream = streamTo(out);
  document.getElementById('patRun').style.display = 'none';
  document.getElementById('patStop').style.display = '';
  patController = new AbortController();
  setBusy(1);
  try {
    const messages = [
      { role: 'system', content: PAT_SYSTEM },
      { role: 'user', content: '实验记录：\n' + txt }
    ];
    await streamLLM({ messages, signal: patController.signal, onDelta: t => stream.push(t) });
    stream.flush();
  } catch (err) {
    stream.push('\n\n' + (err?.name === 'AbortError' ? '[已停止生成]' : formatError(err)));
    stream.flush();
  } finally {
    setBusy(-1);
    patController = null;
    document.getElementById('patRun').style.display = '';
    document.getElementById('patStop').style.display = 'none';
  }
};
document.getElementById('patStop').onclick = () => patController && patController.abort();

/* ============ 效果验证：离线评估产物 ============ */
function cell(v) {
  return `<td class="num">${v}</td>`;
}

fetch(dataUrl('data/metrics.json'))
  .then(r => r.json())
  .then(m => {
    const d = m.dataset;
    document.getElementById('phmMeta').textContent =
      `数据集：${d.runs} 台设备全生命周期（${d.hours_per_run}），共 ${d.samples} 个滑窗样本；训练 ${d.train_runs} 台 / 测试 ${d.test_runs} 台。异常定义：${d.anomaly_definition}。划分：${d.split}。`;

    const tuned = m.classification_tuned || {};
    const bestCls = Object.keys(tuned).length
      ? Object.entries(tuned).sort((a, b) => b[1].f1 - a[1].f1)[0][0]
      : Object.entries(m.classification).sort((a, b) => b[1].f1 - a[1].f1)[0][0];
    let t1 = '<div class="pane-heading" style="margin-bottom:8px">异常检测（距失效 ≤12h，F1 为主指标）</div><div class="table-wrapper" tabindex="0" role="region" aria-label="异常检测模型指标"><table><tr><th>模型</th><th>默认阈值 P / R / F1</th><th>寻优阈值</th><th>寻优后 P / R / F1</th><th>AUC</th></tr>';
    for (const [name, v] of Object.entries(m.classification)) {
      const o = tuned[name];
      t1 += `<tr class="${name === bestCls ? 'best' : ''}"><td>${esc(name)}</td>` +
        `<td class="num">${v.precision.toFixed(3)} / ${v.recall.toFixed(3)} / <b>${v.f1.toFixed(3)}</b></td>` +
        `<td class="num">${o ? o.threshold.toFixed(2) : '—'}</td>` +
        `<td class="num">${o ? `${o.precision.toFixed(3)} / ${o.recall.toFixed(3)} / <b>${o.f1.toFixed(3)}</b>` : '—'}</td>` +
        cell(v.auc.toFixed(3)) + '</tr>';
    }
    const lr0 = m.classification.LogisticRegression;
    const lr1 = tuned.LogisticRegression;
    const gb0 = m.classification.GradientBoosting;
    const gb1 = tuned.GradientBoosting;
    let clsHint = '阈值应由误报与漏报成本决定，而非固定 0.5。';
    if (lr0 && lr1 && gb0 && gb1) {
      clsHint = `阈值寻优：LogisticRegression 提高阈值（${lr1.threshold.toFixed(2)}）后 F1 从 ${lr0.f1.toFixed(3)} 提升至 ${lr1.f1.toFixed(3)}；GradientBoosting 降低阈值（${gb1.threshold.toFixed(2)}）后 F1 从 ${gb0.f1.toFixed(3)} 提升至 ${gb1.f1.toFixed(3)}。具体阈值应结合停机与误报成本权衡。`;
    }
    t1 += `</table></div><div class="hint">${clsHint}</div>`;
    document.getElementById('phmClsTable').innerHTML = t1;

    const bestReg = Object.entries(m.regression).sort((a, b) => a[1].mae - b[1].mae)[0][0];
    let t2 = '<div class="pane-heading" style="margin-bottom:8px">剩余寿命回归（≤48h 区间，绿色为最优）</div><div class="table-wrapper" tabindex="0" role="region" aria-label="剩余寿命回归指标"><table><tr><th>模型</th><th>MAE（小时）</th><th>RMSE（小时）</th></tr>';
    for (const [name, v] of Object.entries(m.regression)) {
      t2 += `<tr class="${name === bestReg ? 'best' : ''}"><td>${esc(name)}</td>${cell(v.mae.toFixed(2))}${cell(v.rmse.toFixed(2))}</tr>`;
    }
    t2 += '</table></div><div class="hint">当前特征下线性模型（Ridge）MAE 最低，说明退化趋势近似线性可解，树模型并未带来额外收益。</div>';
    document.getElementById('phmRegTable').innerHTML = t2;

    if (m.feature_importance && m.feature_importance.length) {
      const max = Math.max(...m.feature_importance.map(x => x.value));
      const methodLabel = m.feature_importance_method ? ` · ${esc(m.feature_importance_method)}` : '';
      const top2 = m.feature_importance.slice(0, 2);
      const topHint = top2.length >= 2
        ? `${esc(top2[0].name)}与${esc(top2[1].name)}贡献最高（合计 ${Math.round((top2[0].value + top2[1].value) * 100)}%），与轴承退化伴随振动抬升和温升一致。`
        : '与轴承退化机理一致。';
      document.getElementById('phmFi').innerHTML =
        `<div style="font-size:13px;font-weight:600;margin-bottom:8px">特征重要性（最优回归模型${methodLabel}）</div>` +
        m.feature_importance.map(x =>
          '<div style="display:flex;align-items:center;gap:8px;margin-bottom:5px;font-size:12.5px">' +
          `<span style="width:80px;color:var(--muted)">${esc(x.name)}</span>` +
          `<span style="flex:1;background:#eef2f7;height:9px;border-radius:5px;overflow:hidden"><span style="display:block;width:${(x.value / max * 100).toFixed(0)}%;height:100%;background:var(--primary)"></span></span>` +
          `<span style="width:44px;text-align:right;font-variant-numeric:tabular-nums">${x.value.toFixed(3)}</span></div>`
        ).join('') +
        `<div class="hint">${topHint}</div>`;
    }
    document.getElementById('phmNote').textContent = m.note;
  })
  .catch(() => {
    document.getElementById('phmMeta').textContent = '指标文件加载失败，请确认 data/metrics.json 可通过 HTTP 访问。';
  });

fetch(dataUrl('data/rag_eval.json'))
  .then(r => r.json())
  .then(e => {
    const specHit1 = document.getElementById('specHit1');
    if (specHit1 && e.vector) specHit1.innerHTML = `HIT@1 <b>${e.vector.hit_at_1.toFixed(3)}</b>`;
    const evalLimit = document.getElementById('evalLimitText');
    if (evalLimit && e.knowledge_base && e.vector && e.baseline) {
      const missCount = (e.vector.misses || []).length;
      evalLimit.textContent = `当前为 ${e.knowledge_base.docs} 篇父文档 / ${e.knowledge_base.child_chunks || '—'} 个子块 / ${e.queries} 条查询，BGE 向量检索 Hit@1 = ${e.vector.hit_at_1.toFixed(3)}（关键词基线 ${e.baseline.hit_at_1.toFixed(3)}），Top-3 未命中 ${missCount} 条；后续可补 BM25+向量混合检索与 Rerank。`;
    }
    document.getElementById('ragMeta').textContent =
      `知识库 ${e.knowledge_base.docs} 篇父文档${e.knowledge_base.child_chunks ? ` / ${e.knowledge_base.child_chunks} 个子块（父子切块）` : ''}（平均 ${e.knowledge_base.avg_chars} 字/篇），查询 ${e.queries} 条（含同义改写与口语排障），向量模型 ${e.model || 'bge-small-zh-v1.5'}。`;
    const b = e.baseline;
    const v = e.vector;
    const row = (label, a, c) =>
      `<tr><td style="text-align:left">${label}</td>${cell(a.toFixed(3))}${cell(`<b>${c.toFixed(3)}</b>`)}` +
      `<td class="num" style="color:var(--ok)">${c - a >= 0 ? '+' : ''}${(c - a).toFixed(3)}</td></tr>`;
    document.getElementById('ragMetrics').innerHTML =
      `<table style="margin-top:4px"><tr><th>指标</th><th>${esc(b.name)}</th><th>${esc(v.name)}</th><th>提升</th></tr>` +
      row('Hit@1', b.hit_at_1, v.hit_at_1) +
      row('Hit@3', b.hit_at_3, v.hit_at_3) +
      row('MRR', b.mrr, v.mrr) +
      '</table>';
    const miss = (v.misses && v.misses.length)
      ? `<div class="hint"><b>向量检索 Top-3 未命中：</b>${v.misses.map(x => esc(x.query)).join('；')}</div>`
      : '<div class="hint"><b>向量检索 20 条全部命中且排在首位</b>，覆盖了「花斑→槽液」「申请保护→专利」等词面不重叠的查询。</div>';
    document.getElementById('ragMisses').innerHTML = `${miss}<div class="note" style="margin-top:10px">${esc(e.note)}</div>`;
  })
  .catch(() => {
    document.getElementById('ragMeta').textContent = '评估结果加载失败，请确认 data/rag_eval.json 可通过 HTTP 访问。';
  });

/* ============ 效果验证：Prompt A/B ============ */
let abController = null;
document.getElementById('abRun').onclick = async () => {
  if (!kbLoaded || busyCount > 0) return;
  const prog = document.getElementById('abProgress');
  const box = document.getElementById('abResult');
  document.getElementById('abRun').style.display = 'none';
  document.getElementById('abStop').style.display = '';
  abController = new AbortController();
  box.innerHTML = '';
  const rows = [];
  setBusy(1);
  try {
    for (let i = 0; i < AB_QUESTIONS.length; i++) {
      const q = AB_QUESTIONS[i];
      const hits = await retrieveMulti(q, 3);
      const ctx = hits.map((h, k) => `【资料${k + 1}】${KB[h.parentIdx].title}\n${KB[h.parentIdx].text}`).join('\n\n');
      const out = {};
      for (const ver of ['V1', 'V2']) {
        prog.textContent = `第 ${i + 1}/${AB_QUESTIONS.length} 题 · ${ver} 生成中…`;
        out[ver] = await streamLLM({
          messages: [
            { role: 'system', content: ver === 'V1' ? AB_V1 : AB_V2 },
            { role: 'user', content: `参考资料：\n${ctx}\n\n问题：${q}` }
          ],
          signal: abController.signal
        });
      }
      const scores = {};
      for (const ver of ['V1', 'V2']) {
        prog.textContent = `第 ${i + 1}/${AB_QUESTIONS.length} 题 · 评审 ${ver}…`;
        const raw = await streamLLM({
          messages: [
            { role: 'system', content: AB_JUDGE },
            { role: 'user', content: `问题：${q}\n\n参考资料：\n${ctx}\n\n待评回答：\n${out[ver]}` }
          ],
          signal: abController.signal,
          jsonMode: true
        });
        try {
          scores[ver] = parseJSONLoose(raw);
        } catch {
          scores[ver] = { traceability: 0, groundedness: 0, clarity: 0, comment: '解析失败' };
        }
      }
      rows.push({ q, out, scores });
    }

    const avg = ver => {
      const ks = ['traceability', 'groundedness', 'clarity'];
      const res = {};
      ks.forEach(k => {
        res[k] = rows.reduce((a, r) => a + (Number(r.scores[ver][k]) || 0), 0) / rows.length;
      });
      res.total = (res.traceability + res.groundedness + res.clarity) / 3;
      return res;
    };
    const a1 = avg('V1');
    const a2 = avg('V2');
    const v2Wins = a2.total >= a1.total;
    let html = '<table><tr><th>版本</th><th>可溯源</th><th>有据可依</th><th>清晰度</th><th>均分</th></tr>' +
      `<tr class="${v2Wins ? '' : 'best'}"><td>V1 无约束</td>${cell(a1.traceability.toFixed(2))}${cell(a1.groundedness.toFixed(2))}${cell(a1.clarity.toFixed(2))}${cell(`<b>${a1.total.toFixed(2)}</b>`)}</tr>` +
      `<tr class="${v2Wins ? 'best' : ''}"><td>V2 引用 + 拒答约束</td>${cell(a2.traceability.toFixed(2))}${cell(a2.groundedness.toFixed(2))}${cell(a2.clarity.toFixed(2))}${cell(`<b>${a2.total.toFixed(2)}</b>`)}</tr></table>`;
    html += `<div class="note" style="margin-top:12px">V2 均分变动 ${a2.total - a1.total >= 0 ? '+' : ''}${(a2.total - a1.total).toFixed(2)}，其中「可溯源」变化 ${a2.traceability - a1.traceability >= 0 ? '+' : ''}${(a2.traceability - a1.traceability).toFixed(2)}。提示词约束改善可审计性，事实准确性仍取决于知识库与检索召回。</div>`;
    html += '<div style="margin-top:12px">' + rows.map((r, i) =>
      '<div style="border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin-bottom:8px">' +
      `<div style="font-size:12.5px;font-weight:600;margin-bottom:6px">Q${i + 1}. ${esc(r.q)}</div>` +
      `<div style="font-size:12px;color:var(--muted);line-height:1.7"><b>V1（${r.scores.V1.traceability || 0}/${r.scores.V1.groundedness || 0}/${r.scores.V1.clarity || 0}）</b> ${esc((r.out.V1 || '').slice(0, 150))}…<br><span>评审：${esc(r.scores.V1.comment || '—')}</span></div>` +
      `<div style="font-size:12px;color:var(--muted);line-height:1.7;margin-top:6px"><b>V2（${r.scores.V2.traceability || 0}/${r.scores.V2.groundedness || 0}/${r.scores.V2.clarity || 0}）</b> ${esc((r.out.V2 || '').slice(0, 150))}…<br><span>评审：${esc(r.scores.V2.comment || '—')}</span></div>` +
      '</div>'
    ).join('') + '</div>';
    box.innerHTML = html;
    prog.textContent = `完成，共 ${AB_QUESTIONS.length * 4} 次模型调用`;
  } catch (err) {
    if (err?.name === 'AbortError') {
      box.innerHTML = '<span class="hint">实验已手动中止。</span>';
      prog.textContent = '已中止';
    } else {
      box.innerHTML = `<span style="color:var(--danger)">${esc(formatError(err))}</span>`;
      prog.textContent = '实验中断';
    }
  } finally {
    setBusy(-1);
    abController = null;
    document.getElementById('abRun').style.display = '';
    document.getElementById('abStop').style.display = 'none';
  }
};
document.getElementById('abStop').onclick = () => abController && abController.abort();
