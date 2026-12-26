// demo-llm 单元测试（零依赖）
// 运行：node verify/demo-llm-test.js
import assert from 'node:assert/strict';
import { parseJSONLoose } from '../public/assets/markdown.js';
import {
  DIAG_SYSTEM,
  QC_SYSTEM,
  PHM_SYSTEM,
  MKT_SYSTEM,
  COPY_SYSTEM,
  RAG_SYSTEM,
  PAT_SYSTEM,
  AB_V1,
  AB_V2,
  AB_JUDGE,
} from '../public/assets/prompts.js';
import { isStaticDemoHost, buildDemoReply, streamDemoLLM } from '../public/assets/demo-llm.js';

assert.equal(isStaticDemoHost('zyxzion.github.io'), true);
assert.equal(isStaticDemoHost('127.0.0.1'), false);
assert.equal(isStaticDemoHost('example.edgeone.run'), false);

// RAG 命中与拒答
const ragHit = buildDemoReply({
  messages: [
    { role: 'system', content: RAG_SYSTEM },
    { role: 'user', content: '参考资料：\n【资料1】《刀具管理规程》\n后刀面磨损 VB 达到 0.3mm 应换刀。\n\n问题：刀具什么时候换' },
  ],
});
assert.ok(ragHit.includes('[1]') && ragHit.includes('刀具管理规程'));

const ragRefuse = buildDemoReply({
  messages: [
    { role: 'system', content: RAG_SYSTEM },
    { role: 'user', content: '参考资料：\n（无命中资料）\n\n问题：今天天气' },
  ],
});
assert.ok(ragRefuse.includes('0.45'));

// AB V1 / V2 / Judge
const ab1 = buildDemoReply({
  messages: [
    { role: 'system', content: AB_V1 },
    { role: 'user', content: '参考资料：\n【资料1】《刀具管理规程》\nVB 0.3mm。\n\n问题：何时换刀' },
  ],
});
const ab2 = buildDemoReply({
  messages: [
    { role: 'system', content: AB_V2 },
    { role: 'user', content: '参考资料：\n【资料1】《刀具管理规程》\nVB 0.3mm。\n\n问题：何时换刀' },
  ],
});
assert.ok(!ab1.includes('[1]') && ab2.includes('[1]'));
const j1 = parseJSONLoose(buildDemoReply({
  jsonMode: true,
  messages: [{ role: 'system', content: AB_JUDGE }, { role: 'user', content: `待评回答：\n${ab1}` }],
}));
const j2 = parseJSONLoose(buildDemoReply({
  jsonMode: true,
  messages: [{ role: 'system', content: AB_JUDGE }, { role: 'user', content: `待评回答：\n${ab2}` }],
}));
assert.ok(j2.traceability > j1.traceability);

// 询盘 JSON
const mkt = parseJSONLoose(buildDemoReply({
  jsonMode: true,
  messages: [
    { role: 'system', content: MKT_SYSTEM },
    { role: 'user', content: '询盘原文：\n需要 6061-T6 铝型材 40×40，月用量 5 吨，交期 15 天内。' },
  ],
}));
assert.equal(mkt.level, 'A');

// 其余模块
assert.ok(buildDemoReply({ messages: [{ role: 'system', content: DIAG_SYSTEM }, { role: 'user', content: '主轴异响振纹' }] }).includes('**可能原因**'));
assert.ok(buildDemoReply({ messages: [{ role: 'system', content: QC_SYSTEM }, { role: 'user', content: '【批次/产品】LOT-1' }] }).includes('一、批次判定'));
assert.ok(buildDemoReply({ messages: [{ role: 'system', content: PHM_SYSTEM }, { role: 'user', content: '振动 4.8' }] }).includes('一、数据判读'));
assert.ok(buildDemoReply({ messages: [{ role: 'system', content: COPY_SYSTEM }, { role: 'user', content: '产品与卖点：6061-T6' }] }).includes('## 官网产品页'));
assert.ok(buildDemoReply({ messages: [{ role: 'system', content: PAT_SYSTEM }, { role: 'user', content: '实验记录：\n水温 30℃' }] }).includes('## 一、技术领域'));

// 流式与 Abort 支持
let streamed = '';
const full = await streamDemoLLM({
  messages: [{ role: 'system', content: PHM_SYSTEM }, { role: 'user', content: '振动 4.8' }],
  onDelta: t => { streamed += t; },
  delayMs: 0,
});
assert.equal(streamed, full);

const ac = new AbortController();
ac.abort();
await assert.rejects(
  () => streamDemoLLM({ messages: [{ role: 'system', content: PHM_SYSTEM }, { role: 'user', content: 'x' }], signal: ac.signal }),
  err => err.name === 'AbortError'
);

console.log('PASS demo-llm-test (all modes + stream + abort)');
