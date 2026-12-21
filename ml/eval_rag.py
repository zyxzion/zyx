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

import numpy as np
import onnxruntime as ort

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KB_PATH = os.path.join(ROOT, "public", "data", "kb.json")
MODEL_DIR = os.path.join(ROOT, "public", "models", "bge-small-zh-v1.5")

# BGE 检索 query 指令前缀（与前端保持一致）
QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："

with open(KB_PATH, encoding="utf-8") as f:
    DOCS = json.load(f)["docs"]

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
    for idx, doc in enumerate(DOCS):
        score = 0
        for t in tk:
            score += doc["text"].count(t) + (2 if t in doc["title"] else 0)
        if score > 0:
            scored.append((idx, score))
    scored.sort(key=lambda x: -x[1])
    return [DOCS[i]["id"] for i, _ in scored[:top_k]]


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


def vector_retrieve(query, top_k=3, doc_vecs=None, emb=None):
    emb = emb or get_embedder()
    if doc_vecs is None:
        doc_vecs = emb.embed([doc_text(d) for d in DOCS], is_query=False)
    q_vec = emb.embed([query], is_query=True)[0]
    sims = doc_vecs @ q_vec  # 已归一化，点积即余弦相似度
    order = np.argsort(-sims)
    return [DOCS[i]["id"] for i in order[:top_k]]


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
    doc_vecs = emb.embed([doc_text(d) for d in DOCS], is_query=False)
    vec = evaluate(lambda q, k: vector_retrieve(q, k, doc_vecs=doc_vecs, emb=emb),
                   "向量检索（bge-small-zh-v1.5）")

    result = {
        "knowledge_base": {"docs": len(DOCS), "avg_chars": int(sum(len(d["text"]) for d in DOCS) / len(DOCS))},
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
        "note": "向量检索用 bge-small-zh-v1.5 语义向量 + 余弦相似度，与前端浏览器内推理同一份权重；关键词为二元组基线，二者在同一 20 条查询上对比。",
    }
    os.makedirs(os.path.join(ROOT, "public", "data"), exist_ok=True)
    with open(os.path.join(ROOT, "public", "data", "rag_eval.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print(f"\n知识库 {len(DOCS)} 篇 / 查询 {len(CASES)} 条")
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
