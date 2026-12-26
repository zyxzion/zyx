// 父子切块单元测试（零依赖）
// 运行：node verify/chunker-test.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CHUNK_CONFIG,
  splitSentences,
  buildParentChildChunks,
  aggregateParentHits,
} from '../public/assets/chunker.js';

const kbPath = new URL('../public/data/kb.json', import.meta.url);
const evalPath = new URL('../public/data/rag_eval.json', import.meta.url);
const kb = JSON.parse(fs.readFileSync(kbPath, 'utf-8'));
const ragEval = JSON.parse(fs.readFileSync(evalPath, 'utf-8'));
const docs = kb.docs;

const { parents, children } = buildParentChildChunks(docs);
assert.equal(docs.length, 30, `expected 30 docs, got ${docs.length}`);
assert.equal(parents.length, docs.length, 'parents length mismatch');
assert.ok(children.length > docs.length, 'expected more child chunks than parent docs');
assert.ok(children.length / docs.length >= 2.5, `expected avg >= 2.5 chunks/doc, got ${children.length / docs.length}`);
assert.equal(children.length, ragEval.knowledge_base.child_chunks, 'JS/Python child_chunks mismatch');

const byParent = new Map();
for (const c of children) {
  assert.ok(c.text.length > 0, `empty chunk text for ${c.id}`);
  assert.ok(c.embedText.startsWith(`${c.title}。`), `embedText missing title prefix for ${c.id}`);
  assert.equal(c.parentId, docs[c.parentIdx].id, `parentId mismatch for ${c.id}`);
  if (!byParent.has(c.parentId)) byParent.set(c.parentId, []);
  byParent.get(c.parentId).push(c);
}

for (const doc of docs) {
  const list = byParent.get(doc.id) || [];
  assert.ok(list.length >= 1, `doc ${doc.id} has no child chunk`);
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i].text;
    const b = list[i + 1].text;
    // 单句已接近 maxChars 时用 Math.max(i+1, j-overlap) 防死循环，不强行整句重复
    if (splitSentences(a).length < 2) continue;
    let hasOverlap = false;
    for (let len = 1; len <= Math.min(a.length, b.length); len++) {
      if (b.startsWith(a.slice(-len))) {
        hasOverlap = true;
        break;
      }
    }
    assert.ok(hasOverlap, `consecutive chunks of ${doc.id} missing overlap`);
  }
}

// 长无标点文本：按滑窗切分且重叠 20 字
const longText = Array.from({ length: 350 }, (_, i) => String(i % 10)).join('');
const parts = splitSentences(longText, CHUNK_CONFIG.maxChars, CHUNK_CONFIG.charOverlap);
assert.ok(parts.length >= 4, `expected >=4 parts for 350-char text, got ${parts.length}`);
for (const p of parts) {
  assert.ok(p.length <= CHUNK_CONFIG.maxChars, `part exceeds maxChars: ${p.length}`);
}
for (let i = 0; i < parts.length - 1; i++) {
  assert.equal(
    parts[i].slice(-CHUNK_CONFIG.charOverlap),
    parts[i + 1].slice(0, CHUNK_CONFIG.charOverlap),
    'sliding window overlap mismatch'
  );
}

// 父级聚合：同父取最高分（平分取较小 childIdx），按分数降序截断 topN
const agg = aggregateParentHits(
  [
    { parentIdx: 1, childIdx: 2, score: 0.61, mode: 'vector' },
    { parentIdx: 1, childIdx: 0, score: 0.82, mode: 'vector' },
    { parentIdx: 0, childIdx: 1, score: 0.75, mode: 'vector' },
    { parentIdx: 2, childIdx: 0, score: 0.82, mode: 'vector' },
    { parentIdx: 3, childIdx: 0, score: 0.50, mode: 'vector' },
  ],
  2
);
assert.equal(agg.length, 2);
assert.equal(agg[0].parentIdx, 1);
assert.equal(agg[0].childIdx, 0);
assert.equal(agg[0].score, 0.82);
assert.equal(agg[1].parentIdx, 2);
assert.equal(agg[1].score, 0.82);

console.log(`PASS chunker-test (docs=${docs.length}, CHILD_COUNT=${children.length})`);
