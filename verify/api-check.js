// edge-functions/api/chat.js 单元测试与可选线上健康检查（零依赖）
// 用法：
//   node verify/api-check.js
//   node verify/api-check.js --url http://127.0.0.1:3000
import assert from 'node:assert/strict';
import { onRequestGet, onRequestPost } from '../edge-functions/api/chat.js';

const urlIdx = process.argv.indexOf('--url');
if (urlIdx >= 0) {
  const base = (process.argv[urlIdx + 1] || '').replace(/\/+$/, '');
  if (!base) {
    console.error('用法：node verify/api-check.js --url <baseUrl>');
    process.exit(1);
  }
  const res = await fetch(`${base}/api/chat`);
  const data = await res.json();
  console.log(`[health] HTTP ${res.status}`, data);
  assert.equal(res.status, 200);
  assert.equal(typeof data.ok, 'boolean');
  assert.equal(typeof data.model, 'string');
  console.log('PASS: 线上健康检查通过');
  process.exit(0);
}

function makeReq(body, headers = {}) {
  return new Request('https://example.edgeone.app/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers
    },
    body: JSON.stringify(body)
  });
}

let pass = 0;
async function test(name, fn) {
  await fn();
  pass++;
  console.log('  PASS ' + name);
}

const origFetch = globalThis.fetch;

try {
  await test('缺 Key 时 GET 返回 ok=false', async () => {
    const r = await onRequestGet({ env: {} });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.model, 'glm-4-flash');
  });

  await test('缺 Key 时 POST 返回 503', async () => {
    const r = await onRequestPost({
      request: makeReq({ messages: [{ role: 'user', content: 'hi' }] }),
      env: {}
    });
    assert.equal(r.status, 503);
  });

  const testEnv = { LLM_API_KEY: 'test-key-not-real', LLM_MODEL: 'glm-4-flash' };

  await test('配 Key 后 GET 返回 ok=true 且不泄露 Key', async () => {
    const r = await onRequestGet({ env: testEnv });
    const text = await r.text();
    assert.ok(!text.includes('test-key-not-real'));
    const j = JSON.parse(text);
    assert.equal(j.ok, true);
    assert.equal(j.model, 'glm-4-flash');
  });

  await test('跨源 Origin 返回 403', async () => {
    const r = await onRequestPost({
      request: makeReq(
        { messages: [{ role: 'user', content: 'hi' }] },
        { origin: 'https://evil.example.com' }
      ),
      env: testEnv
    });
    assert.equal(r.status, 403);
  });

  await test('同源 Origin 放行且非法 messages 返回 400', async () => {
    const r1 = await onRequestPost({
      request: makeReq(
        { messages: [] },
        { origin: 'https://example.edgeone.app', 'eo-connecting-ip': '198.51.100.10' }
      ),
      env: testEnv
    });
    assert.equal(r1.status, 400);
    const r2 = await onRequestPost({
      request: makeReq(
        { messages: [{ role: 'tool', content: 'x' }] },
        { 'eo-connecting-ip': '198.51.100.11' }
      ),
      env: testEnv
    });
    assert.equal(r2.status, 400);
    const r3 = await onRequestPost({
      request: makeReq(
        { messages: [{ role: 'user', content: 'a'.repeat(25000) }] },
        { 'eo-connecting-ip': '198.51.100.12' }
      ),
      env: testEnv
    });
    assert.equal(r3.status, 400);
  });

  await test('合法 POST 固定服务端模型、透传 jsonMode 与 SSE 流', async () => {
    let capturedUrl = '';
    let capturedInit = null;
    const sseBody = 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n';
    globalThis.fetch = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response(new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(sseBody));
          ctrl.close();
        }
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const r = await onRequestPost({
      request: makeReq(
        {
          model: 'gpt-4o-fake-override',
          messages: [{ role: 'user', content: '测试' }],
          jsonMode: true
        },
        { origin: 'https://example.edgeone.app', 'eo-connecting-ip': '198.51.100.20' }
      ),
      env: testEnv
    });

    assert.equal(r.status, 200);
    assert.ok(r.headers.get('content-type').includes('text/event-stream'));
    assert.equal(capturedUrl, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
    assert.equal(capturedInit.headers.Authorization, 'Bearer test-key-not-real');
    const sent = JSON.parse(capturedInit.body);
    assert.equal(sent.model, 'glm-4-flash');
    assert.equal(sent.stream, true);
    assert.deepEqual(sent.response_format, { type: 'json_object' });
    const outText = await r.text();
    assert.equal(outText, sseBody);
  });
} finally {
  globalThis.fetch = origFetch;
}

console.log(`\n=== 结果: ${pass} 项全部通过 ===`);
