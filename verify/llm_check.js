#!/usr/bin/env node
/**
 * 大模型调用关键路径自检（零依赖，Node 18+）
 *
 * 设计要点：endpoint 与 publishableKey 不在此处重复声明，而是从 index.html
 * 正则解析，保证「验证的配置」与「页面实际使用的配置」永远一致——避免出现
 * 页面改了 endpoint、脚本还在验旧地址的假通过。
 *
 * 用法：node verify/llm_check.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const pick = (re, label) => {
  const m = html.match(re);
  if (!m) {
    console.error(`[FAIL] 无法从 index.html 解析 ${label}`);
    process.exit(1);
  }
  return m[1];
};

const endpoint = pick(/endpoint:\s*'([^']+)'/, 'endpoint');
const key = pick(/publishableKey:\s*'([^']+)'/, 'publishableKey');
const auth = { 'x-wb-webapp-access-key': key };

console.log('[config] endpoint =', endpoint);
console.log('[config] key      =', key.slice(0, 12) + '…');

(async () => {
  // 1) 模型列表
  const mr = await fetch(`${endpoint}/.cloud/llm/models`, { headers: { accept: 'application/json', ...auth } });
  if (!mr.ok) throw new Error(`模型列表 HTTP ${mr.status}`);
  const raw = await mr.json();
  const models = Array.isArray(raw) ? raw : (raw.data || []);
  const usable = models.filter(m => m.enabled !== false && m.disabled !== true);
  console.log(`[models] 可用 ${usable.length} 个：${usable.map(m => m.id).join(', ')}`);
  if (!usable.length) throw new Error('无可用模型');

  // 2) 流式对话（与页面相同的调用形态）
  const model = (usable.find(m => m.isDefault) || usable[0]).id;
  console.log('[models] 选用:', model);
  const cr = await fetch(`${endpoint}/.cloud/llm/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...auth },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: '只输出 JSON，不要任何多余文字。' },
        { role: 'user', content: '输出 {"ok":true}' }
      ],
      stream: true,
      stream_options: { include_usage: true }
    })
  });
  if (!cr.ok) throw new Error(`对话 HTTP ${cr.status}`);

  let text = '', chunks = 0, usage = null;
  const decoder = new TextDecoder();
  let buf = '';
  for await (const part of cr.body) {
    buf += decoder.decode(part, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith('data:')) continue;
      const payload = s.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let json;
      try { json = JSON.parse(payload); } catch { continue; }
      chunks++;
      const d = json.choices?.[0]?.delta;
      if (d?.content) text += d.content;
      if (json.usage) usage = json.usage;
    }
  }

  console.log(`[stream] 收到 ${chunks} 个分块，累计 ${text.length} 字符`);
  console.log('[reply] ', text.trim().slice(0, 80));
  if (usage) console.log('[usage] total_tokens =', usage.total_tokens);

  if (!text.trim()) throw new Error('回复为空');
  console.log('PASS: 模型列表与流式对话均正常');
})().catch(err => {
  console.error('[FAIL]', err?.message || err);
  process.exit(1);
});
