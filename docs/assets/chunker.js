// 父子切块（Parent-Child Chunking）：子块按句切分并保留重叠，检索命中后聚合回填完整父文档

export const CHUNK_CONFIG = Object.freeze({
  maxChars: 120,
  overlapSentences: 1,
  charOverlap: 20,
});

export function splitSentences(
  text,
  maxChars = CHUNK_CONFIG.maxChars,
  charOverlap = CHUNK_CONFIG.charOverlap
) {
  const cleaned = String(text || '').trim();
  if (!cleaned) return [];
  const rawParts = cleaned
    .split(/(?<=[。！？；\n])/)
    .map(p => p.trim())
    .filter(Boolean);
  const step = Math.max(1, maxChars - Math.min(charOverlap, maxChars - 1));
  const out = [];
  for (const part of rawParts) {
    if (part.length <= maxChars) {
      out.push(part);
      continue;
    }
    let start = 0;
    while (start < part.length) {
      const end = Math.min(start + maxChars, part.length);
      out.push(part.slice(start, end));
      if (end >= part.length) break;
      start += step;
    }
  }
  return out;
}

export function buildParentChildChunks(docs, config = {}) {
  const maxChars = config.maxChars ?? CHUNK_CONFIG.maxChars;
  const overlapSentences = config.overlapSentences ?? CHUNK_CONFIG.overlapSentences;
  const charOverlap = config.charOverlap ?? CHUNK_CONFIG.charOverlap;

  const children = [];
  docs.forEach((doc, parentIdx) => {
    const sents = splitSentences(doc.text, maxChars, charOverlap);
    const chunks = [];
    if (!sents.length) {
      chunks.push(String(doc.text || ''));
    } else {
      let i = 0;
      while (i < sents.length) {
        const cur = [];
        let len = 0;
        let j = i;
        while (j < sents.length) {
          const s = sents[j];
          if (cur.length && len + s.length > maxChars) break;
          cur.push(s);
          len += s.length;
          j++;
        }
        chunks.push(cur.join(''));
        if (j >= sents.length) break;
        i = Math.max(i + 1, j - overlapSentences);
      }
    }
    const total = chunks.length;
    chunks.forEach((chunkText, k) => {
      children.push({
        id: `${doc.id}#c${k}`,
        parentId: doc.id,
        parentIdx,
        title: doc.title,
        tags: doc.tags || [],
        text: chunkText,
        embedText: `${doc.title}。${chunkText}`,
        chunkIdx: k,
        chunkTotal: total,
      });
    });
  });

  return { parents: docs, children };
}

export function aggregateParentHits(scoredChildren, topN = 3) {
  const bestByParent = new Map();
  for (const item of scoredChildren) {
    const prev = bestByParent.get(item.parentIdx);
    if (
      !prev ||
      item.score > prev.score ||
      (item.score === prev.score && item.childIdx < prev.childIdx)
    ) {
      bestByParent.set(item.parentIdx, item);
    }
  }
  return Array.from(bestByParent.values())
    .sort((a, b) => (b.score - a.score) || (a.childIdx - b.childIdx))
    .slice(0, topN);
}
