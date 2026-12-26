"""
RAG 检索效果评估：关键词基线 vs 向量检索（bge-small-zh-v1.5）

在 20 条查询（含 6 条同义改写）上对比两种检索方法：
  1. 关键词（中文二元组 + 标题加权）
  2. 向量检索（BGE 语义向量 + 余弦相似度）

方法：
  - 知识库 public/data/kb.json（11 篇）
  - 向量化：onnxruntime 加载 public/models/bge-small-zh-v1.5/onnx/model_quantized.onnx
    （与前端 Transformers.js 加载的是同一份权重）
  - BGE 推荐：query 加指令前缀；CLS 池化 + L2 归一化
  - 指标：Hit@1 / Hit@3 / MRR

运行：python ml/eval_rag.py
依赖：onnxruntime, numpy（见 requirements.txt）
"""
import json
import os
import re

import numpy as np
import onnxruntime as ort

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KB_PATH = os.path.join(ROOT, "public", "data", "kb.json")
MODEL_DIR = os.path.join(ROOT, "public", "models", "bge-small-zh-v1.5")

# 父子切块参数（与前端 public/assets/chunker.js 保持一致）
MAX_CHARS = 120
OVERLAP_SENTS = 1
CHAR_OVERLAP = 20

# BGE 检索 query 指令前缀（与前端保持一致）
QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："

with open(KB_PATH, encoding="utf-8") as f:
    DOCS = json.load(f)["docs"]


def split_sentences(text, max_chars=MAX_CHARS, char_overlap=CHAR_OVERLAP):
    cleaned = str(text or "").strip()
    if not cleaned:
        return []
    raw_parts = [p.strip() for p in re.split(r"(?<=[。！？；\n])", cleaned) if p.strip()]
    step = max(1, max_chars - min(char_overlap, max_chars - 1))
    out = []
    for part in raw_parts:
        if len(part) <= max_chars:
            out.append(part)
            continue
        start = 0
        while start < len(part):
            end = min(start + max_chars, len(part))
            out.append(part[start:end])
            if end >= len(part):
                break
            start += step
    return out


def build_parent_child_chunks(docs, max_chars=MAX_CHARS, overlap_sents=OVERLAP_SENTS, char_overlap=CHAR_OVERLAP):
    children = []
    for parent_idx, doc in enumerate(docs):
        sents = split_sentences(doc["text"], max_chars, char_overlap)
        chunks = []
        if not sents:
            chunks.append(str(doc["text"] or ""))
        else:
            i = 0
            while i < len(sents):
                cur = []
                length = 0
                j = i
                while j < len(sents):
                    s = sents[j]
                    if cur and length + len(s) > max_chars:
                        break
                    cur.append(s)
                    length += len(s)
                    j += 1
                chunks.append("".join(cur))
                if j >= len(sents):
                    break
                i = max(i + 1, j - overlap_sents)
        total = len(chunks)
        for k, chunk_text in enumerate(chunks):
            children.append({
                "id": f"{doc['id']}#c{k}",
                "parent_id": doc["id"],
                "parent_idx": parent_idx,
                "title": doc["title"],
                "text": chunk_text,
                "embed_text": f"{doc['title']}。{chunk_text}",
                "chunk_idx": k,
                "chunk_total": total,
            })
    return children


def aggregate_parent_hits(scored_children, top_k=3):
    best = {}
    for parent_id, chunk_idx, score in scored_children:
        prev = best.get(parent_id)
        if prev is None or score > prev[1] or (score == prev[1] and chunk_idx < prev[0]):
            best[parent_id] = (chunk_idx, score)
    ranked = sorted(best.items(), key=lambda x: (-x[1][1], x[1][0]))
    return [pid for pid, _ in ranked[:top_k]]


CHILDREN = build_parent_child_chunks(DOCS)

# 标注集：query -> 期望命中的文档 id（允许多个等价答案）
CASES = [
    ("刀具寿命到了有什么判断标准", ["kb-tool"]),
    ("换刀之后要做什么检验", ["kb-tool", "kb-qc"]),
    ("加工表面有振纹是什么原因", ["kb-spindle"]),
    ("主轴振动多少需要检修", ["kb-spindle"]),
    ("液压油温报警怎么处理", ["kb-hydraulic"]),
    ("挤压速度太快会有什么缺陷", ["kb-extrusion"]),
    ("6061 固溶时效参数是多少", ["kb-heat"]),
    ("热处理后硬度不够可能是什么原因", ["kb-heat"]),
    ("首件检验流程是什么", ["kb-qc"]),
    ("连续三点尺寸偏移怎么办", ["kb-qc"]),
    ("班前点检要检查哪些项目", ["kb-check"]),
    ("客户投诉几小时内响应", ["kb-claim"]),
    ("询盘怎么分级和报价", ["kb-marketing"]),
    ("专利交底书要写哪些内容", ["kb-patent"]),
    # —— 难样本：同义改写、词面不重叠，检验检索的语义泛化能力（基线算法的短板）——
    ("客户现场出了安全问题多久必须到人", ["kb-claim"]),
    ("产品表面有花斑是不是槽液出问题了", ["kb-surface"]),
    ("怎么避免整批尺寸都做废", ["kb-qc"]),
    ("模具用久了什么时候该拆下来修", ["kb-extrusion"]),
    ("技术方案是该申请保护还是自己藏着", ["kb-patent"]),
    ("给客户回价格的时候要写清楚哪些信息", ["kb-marketing"]),
    # —— 扩充覆盖 19 篇新增工业 / MES / 交付 / 质量 SOP ——
    ("水箱里的乳化液发臭生锈怎么调", ["kb-coolant"]),
    ("工件薄壁夹完变形翘曲怎么防", ["kb-fixture"]),
    ("机床报伺服过载或者撞限位怎么恢复", ["kb-alarm"]),
    ("钻深孔老缠铁屑把表面划花怎么办", ["kb-chip"]),
    ("怎么判断产线尺寸是不是失控飘了", ["kb-spc"]),
    ("换刀和不良品怎么在系统里绑定追溯", ["kb-mes"]),
    ("修机的时候怎么防止别人误合闸启动", ["kb-safety"]),
    ("气动夹具老带水压力不稳查哪", ["kb-air"]),
    ("新程序第一次上机床怕撞刀怎么验", ["kb-cam"]),
    ("要做高强度结构件选6061还是7075", ["kb-material"]),
    ("三坐标测位置度老差几个丝是不是温度问题", ["kb-tolerance"]),
    ("黑色氧化膜要过720小时盐雾怎么控", ["kb-anodize"]),
    ("小批量试完怎么才能正式转量产", ["kb-trial"]),
    ("图纸内腔拐角太尖加工不了怎么改设计", ["kb-dfm"]),
    ("客户要打样确认需要交哪些报告", ["kb-sample"]),
    ("客户中途改图纸怎么避免做错旧版本", ["kb-contract"]),
    ("出口海运精密铝件怎么打包防锈防磕", ["kb-pack"]),
    ("现场交付验收要签哪些东西才算闭环", ["kb-delivery"]),
    ("客户问单件加工报价是怎么算出来的", ["kb-cost"]),
    ("怎么算加工工艺能力够不够稳定", ["kb-spc"]),
]


# ============ 关键词检索（与前端降级策略一致） ============
def kw_tokens(q):
    out = []
    for i in range(len(q) - 1):
        g = q[i:i + 2]
        if all('\u4e00' <= ch <= '\u9fa5' for ch in g):
            out.append(g)
    return out


def keyword_retrieve(query, top_k=3):
    tk = kw_tokens(query)
    scored = []
    for c in CHILDREN:
        score = 0
        for t in tk:
            score += c["text"].count(t) + (2 if t in c["title"] else 0)
        if score > 0:
            scored.append((c["parent_id"], c["chunk_idx"], score))
    return aggregate_parent_hits(scored, top_k)


# ============ 向量检索（bge-small-zh-v1.5） ============
class BGEEmbedder:
    def __init__(self):
        self.sess = ort.InferenceSession(
            os.path.join(MODEL_DIR, "onnx", "model_quantized.onnx"),
            providers=["CPUExecutionProvider"],
        )
        self.vocab = self._load_vocab()

    def _load_vocab(self):
        # 从 tokenizer.json 读取词表（BertTokenizer 的 vocab 映射）
        with open(os.path.join(MODEL_DIR, "tokenizer.json"), encoding="utf-8") as f:
            tok = json.load(f)
        vocab = tok["model"]["vocab"]
        # tokenizer.json 里的 vocab 可能是 list 或 dict
        if isinstance(vocab, list):
            return {w: i for i, w in enumerate(vocab)}
        return vocab

    def _tokenize(self, text, max_len=512):
        # 简化版 BertTokenizer：按字切分（中文），特殊 token 处理
        # 与 Transformers.js 的 BertTokenizer 行为对齐：中文逐字 + [CLS]/[SEP]
        cls = self.vocab["[CLS]"]
        sep = self.vocab["[SEP]"]
        unk = self.vocab.get("[UNK]", 100)
        ids = [cls]
        for ch in text:
            # 中文单字、英文/数字直接查表；空格跳过
            if ch == " ":
                continue
            ids.append(self.vocab.get(ch, self.vocab.get(ch.lower(), unk)))
        ids = ids[: max_len - 1] + [sep]
        mask = [1] * len(ids)
        token_type = [0] * len(ids)
        return ids, mask, token_type

    def embed(self, texts, is_query=False):
        """批量编码文本，返回 L2 归一化后的 CLS 向量矩阵 (n, 512)。"""
        vecs = []
        for t in texts:
            if is_query:
                t = QUERY_PREFIX + t
            ids, mask, tt = self._tokenize(t)
            ids = np.array([ids], dtype=np.int64)
            mask = np.array([mask], dtype=np.int64)
            tt = np.array([tt], dtype=np.int64)
            hidden = self.sess.run(None, {
                "input_ids": ids, "attention_mask": mask, "token_type_ids": tt,
            })[0]  # (1, seq, 512)
            cls_vec = hidden[0, 0, :]  # CLS 位置
            norm = np.linalg.norm(cls_vec)
            vecs.append(cls_vec / (norm + 1e-12))
        return np.stack(vecs)


_embedder = None


def get_embedder():
    global _embedder
    if _embedder is None:
        _embedder = BGEEmbedder()
    return _embedder


def doc_text(d):
    """文档向量化文本：标题 + 正文拼接（与关键词基线把标题纳入打分对齐）。"""
    return d["title"] + "。" + d["text"]


def vector_retrieve(query, top_k=3, child_vecs=None, emb=None):
    emb = emb or get_embedder()
    if child_vecs is None:
        child_vecs = emb.embed([c["embed_text"] for c in CHILDREN], is_query=False)
    q_vec = emb.embed([query], is_query=True)[0]
    sims = child_vecs @ q_vec  # 已归一化，点积即余弦相似度
    scored = [(c["parent_id"], c["chunk_idx"], float(sc)) for c, sc in zip(CHILDREN, sims)]
    return aggregate_parent_hits(scored, top_k)


def evaluate(retrieve_fn, label):
    hit1 = hit3 = 0
    rr_sum = 0.0
    details = []
    for q, expected in CASES:
        got = retrieve_fn(q, 3)
        rank = next((i + 1 for i, d in enumerate(got) if d in expected), None)
        hit1 += 1 if rank == 1 else 0
        hit3 += 1 if rank and rank <= 3 else 0
        rr_sum += (1.0 / rank) if rank else 0.0
        details.append({"query": q, "retrieved": got, "expected": expected, "rank": rank})
    n = len(CASES)
    return {
        "label": label,
        "hit_at_1": round(hit1 / n, 3),
        "hit_at_3": round(hit3 / n, 3),
        "mrr": round(rr_sum / n, 3),
        "misses": [d for d in details if not d["rank"]],
        "details": details,
    }


def main():
    print("关键词基线评估中…")
    kw = evaluate(keyword_retrieve, "关键词（二元组）")

    print("向量检索评估中（首次运行需加载模型，稍候）…")
    emb = get_embedder()
    child_vecs = emb.embed([c["embed_text"] for c in CHILDREN], is_query=False)
    vec = evaluate(lambda q, k: vector_retrieve(q, k, child_vecs=child_vecs, emb=emb),
                   "向量检索（bge-small-zh-v1.5）")
    in_domain_top1 = [
        float(np.max(child_vecs @ emb.embed([q], is_query=True)[0]))
        for q, _ in CASES
    ]

    result = {
        "knowledge_base": {
            "docs": len(DOCS),
            "child_chunks": len(CHILDREN),
            "avg_chars": int(sum(len(d["text"]) for d in DOCS) / len(DOCS)),
            "chunk_strategy": f"parent-child (max_chars={MAX_CHARS}, overlap_sents={OVERLAP_SENTS}, char_overlap={CHAR_OVERLAP})",
        },
        "queries": len(CASES),
        "baseline": {
            "name": kw["label"], "hit_at_1": kw["hit_at_1"], "hit_at_3": kw["hit_at_3"], "mrr": kw["mrr"],
            "misses": kw["misses"],
        },
        "vector": {
            "name": vec["label"], "hit_at_1": vec["hit_at_1"], "hit_at_3": vec["hit_at_3"], "mrr": vec["mrr"],
            "misses": vec["misses"],
        },
        # 兼容旧字段：前端若只读顶层 hit_at_* 也能工作，但新前端会读 baseline/vector
        "hit_at_1": vec["hit_at_1"],
        "hit_at_3": vec["hit_at_3"],
        "mrr": vec["mrr"],
        "model": "bge-small-zh-v1.5 (q8, 512d)",
        "note": "父子切块（子块按句重叠切分召回 + 父文档聚合回填）；向量检索用 bge-small-zh-v1.5 语义向量 + 余弦相似度，与前端浏览器内推理同一份权重；关键词为二元组基线，二者在同一 40 条查询上对比。",
    }
    os.makedirs(os.path.join(ROOT, "public", "data"), exist_ok=True)
    with open(os.path.join(ROOT, "public", "data", "rag_eval.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print(f"\n知识库 {len(DOCS)} 篇父文档 / {len(CHILDREN)} 个子块 / 查询 {len(CASES)} 条")
    print(f"域内 Top-1 余弦相似度：min={min(in_domain_top1):.3f}, avg={np.mean(in_domain_top1):.3f}")
    print(f"{'指标':<10}{'关键词基线':>14}{'向量检索':>14}{'提升':>12}")
    for key, label in [("hit_at_1", "Hit@1"), ("hit_at_3", "Hit@3"), ("mrr", "MRR")]:
        a, b = kw[key], vec[key]
        diff = b - a
        arrow = "↑" if diff > 0 else ("↓" if diff < 0 else "—")
        print(f"{label:<10}{a:>14.3f}{b:>14.3f}{arrow}{abs(diff):>10.3f}")
    if vec["misses"]:
        print("\n向量检索仍未命中的查询：")
        for m in vec["misses"]:
            print(" -", m["query"], "->", m["retrieved"])
    print("\n已写入 public/data/rag_eval.json")


if __name__ == "__main__":
    main()
