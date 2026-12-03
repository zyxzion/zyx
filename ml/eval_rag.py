"""
RAG 检索效果评估：验证关键词检索与（可替换的）向量检索在工艺问答上的命中率

方法：
  - 知识库 data/kb.json（11 篇：设备/工艺/质量/营销/研发规范节选）
  - 14 条标注查询，每条给出「应命中的文档 id」
  - 检索算法与前端 index.html 完全一致（中文二元组 + 标题加权），保证离线指标可对应线上行为
  - 指标：Hit@1 / Hit@3 / MRR

运行：python ml/eval_rag.py
"""
import json
import os

with open("data/kb.json", encoding="utf-8") as f:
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


def tokens(q):
    out = []
    for i in range(len(q) - 1):
        g = q[i:i + 2]
        if all('\u4e00' <= ch <= '\u9fa5' for ch in g):
            out.append(g)
    return out


def retrieve(query, top_k=3):
    tk = tokens(query)
    scored = []
    for idx, doc in enumerate(DOCS):
        score = 0
        for t in tk:
            score += doc["text"].count(t) + (2 if t in doc["title"] else 0)
        if score > 0:
            scored.append((idx, score))
    scored.sort(key=lambda x: -x[1])
    return [DOCS[i]["id"] for i, _ in scored[:top_k]]


def main():
    hit1 = hit3 = 0
    rr_sum = 0.0
    details = []
    for q, expected in CASES:
        got = retrieve(q, 3)
        rank = next((i + 1 for i, d in enumerate(got) if d in expected), None)
        hit1 += 1 if rank == 1 else 0
        hit3 += 1 if rank and rank <= 3 else 0
        rr_sum += (1.0 / rank) if rank else 0.0
        details.append({"query": q, "retrieved": got, "expected": expected, "rank": rank})

    n = len(CASES)
    result = {
        "knowledge_base": {"docs": len(DOCS), "avg_chars": int(sum(len(d["text"]) for d in DOCS) / len(DOCS))},
        "queries": n,
        "hit_at_1": round(hit1 / n, 3),
        "hit_at_3": round(hit3 / n, 3),
        "mrr": round(rr_sum / n, 3),
        "misses": [d for d in details if not d["rank"]],
        "note": "关键词（二元组）检索为演示基线；生产环境应替换为向量检索 + 重排，并在同一标注集上复测 Hit@3。",
    }
    os.makedirs("data", exist_ok=True)
    with open("data/rag_eval.json", "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print(f"知识库 {len(DOCS)} 篇 / 查询 {n} 条")
    print(f"Hit@1 = {result['hit_at_1']:.3f}   Hit@3 = {result['hit_at_3']:.3f}   MRR = {result['mrr']:.3f}")
    if result["misses"]:
        print("未命中：")
        for m in result["misses"]:
            print(" -", m["query"], "->", m["retrieved"])
    print("已写入 data/rag_eval.json")


if __name__ == "__main__":
    main()
