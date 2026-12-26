# 轻量化 LLM 与本地 RAG 助手

> **在线交互演示（永久可访问）**：<https://zyxzion.github.io/zyx/>（GitHub Pages 静态托管：浏览器本地 `bge-small-zh-v1.5` 父子切块向量检索与离线评估图表真实运行；大模型生成部分在无 `/api/chat` 代理时自动切换静态演示响应，接入 EdgeOne Pages 或本地 `node dev-server.js` 可启用实时流式生成。）

面向制造场景的轻量级单页应用，包含生产、营销、研发三类常用工具，以及离线评估和 Prompt A/B 实验。后端仅保留一个 `/api/chat` 转发函数（腾讯云 EdgeOne Pages 边缘函数），API Key 仅保存在服务端环境变量中。

## 功能

- **生产制造**：设备故障多轮诊断、质检报告生成、48h 模拟振动/温度趋势告警与 RUL 线性外推。
- **市场营销**：客户询盘结构化分级（JSON）、多渠道文案生成（官网 / 朋友圈 / 邮件）。
- **研发技术**：工艺知识库问答（父子切块：子块按句重叠召回 + 父文档完整回填；浏览器本地 `bge-small-zh-v1.5` q8 ONNX 推理，加载失败自动回退二元组关键词检索）、专利交底书初稿。
- **效果验证**：PHM 异常检测与 RUL 回归离线评估、RAG 检索 Hit@K/MRR 对比、Prompt A/B（LLM-as-Judge）。

## 目录结构

```text
edge-functions/
  api/
    chat.js          # EdgeOne Pages 边缘函数，OpenAI 兼容 SSE 转发 + 来源校验/限流
public/
  index.html         # 页面入口
  assets/
    style.css        # 样式
    markdown.js      # 轻量 Markdown 渲染（先转义后套白名单标签）与 SSE 流式节流
    chunker.js       # 父子切块（子块按句+重叠切分、长无标点滑窗兜底、父级聚合）
    demo-llm.js      # GitHub Pages 静态演示兜底（无 /api/chat 代理时本地生成演示回复）
    prompts.js       # 场景提示词与示例数据
    app.js           # 交互逻辑、/api/chat 调用、本地向量检索与评估渲染
  data/              # 知识库与离线评估结果（kb.json / metrics.json / rag_eval.json）
  models/            # bge-small-zh-v1.5（q8 ONNX，22.9MB）
docs/                # GitHub Pages 发布目录（由 scripts/sync-pages.mjs 从 public/ 同步生成）
scripts/
  sync-pages.mjs     # 同步 public/ -> docs/ 并生成 .nojekyll
ml/
  train_phm.py       # 合成时序生成、按设备分组评估、GroupKFold 阈值寻优
  eval_rag.py        # 父子切块下关键词基线 vs BGE 向量检索评估
verify/
  render-test.js     # markdown 渲染与 XSS 断言（25 项）
  api-check.js       # edge-functions/api/chat.js 单元测试与可选线上健康检查
  chunker-test.js    # 父子切块、重叠与父级聚合单元测试
  demo-llm-test.js   # 静态演示兜底全模式与 Abort 单元测试
dev-server.js        # 零依赖本地开发服务（托管 public/ 并挂载 /api/chat）
edgeone.json         # EdgeOne Pages 静态输出目录配置
```

## 本地运行

需要 Node.js 20+。

```bash
cp .env.example .env
# 在 .env 中填入 LLM_API_KEY（默认对接智谱 glm-4-flash，免费模型）
node dev-server.js
# 访问 http://127.0.0.1:3000
```

如需切换其他 OpenAI 兼容服务（如 DeepSeek、硅基流动、阿里云百炼），修改 `.env` 中的 `LLM_BASE_URL` 和 `LLM_MODEL` 即可。

运行检查：

```bash
npm run sync:pages
npm run test:render
npm run test:api
npm run test:chunker
npm run test:demo
```

## 部署到腾讯云 EdgeOne Pages

1. 在腾讯云 EdgeOne Pages（EdgeOne Makers）控制台导入 GitHub 仓库。
2. 构建设置：构建命令留空，输出目录填 `./public`（`edgeone.json` 已声明）。
3. 在项目「环境变量」中添加：
   - `LLM_API_KEY`（必填）
   - `LLM_BASE_URL`（可选，默认 `https://open.bigmodel.cn/api/paas/v4`）
   - `LLM_MODEL`（可选，默认 `glm-4-flash`）
4. 部署完成后访问生成的域名，可通过 `node verify/api-check.js --url https://<your-domain>` 确认 `/api/chat` 状态。

## 离线实验复现

```bash
pip install -r requirements.txt
python ml/train_phm.py   # 更新 public/data/metrics.json
python ml/eval_rag.py    # 更新 public/data/rag_eval.json
```

### 当前离线结果

**PHM 预测性维护（40 台设备合成时序，按设备 28 训练 / 12 测试）**

| 模型 | 默认阈值 P / R / F1 | 寻优阈值 | 寻优后 P / R / F1 | AUC |
|---|---|---|---|---|
| LogisticRegression | 0.482 / 0.938 / 0.637 | 0.76 | 0.565 / 0.819 / **0.669** | 0.976 |
| RandomForest | 0.611 / 0.743 / 0.671 | 0.34 | 0.517 / 0.861 / 0.646 | 0.963 |
| GradientBoosting | 0.678 / 0.556 / 0.611 | 0.24 | 0.542 / 0.806 / 0.648 | 0.962 |

RUL 回归（≤48h）：Ridge MAE **6.76h**（RMSE 8.19h），优于 GBR（6.81h）和 RF（7.04h）。

**RAG 检索（30 篇父文档 / 81 个子块，父子切块 120 字上限 + 1 句重叠；40 条查询，含口语与同义改写）**

| 指标 | 关键词（二元组） | 向量检索（bge-small-zh-v1.5） |
|---|---|---|
| Hit@1 | 0.825 | **0.950** |
| Hit@3 | 0.950 | **0.975** |
| MRR | 0.887 | **0.963** |

## 已知局限

- PHM 数据基于轴承退化机理合成，实际应用需要接入真实设备历史数据重训。
- RAG 评测集已扩充至 30 篇父文档 / 81 个子块 / 40 条查询（`Hit@1 = 0.950`, `MRR = 0.963`, Top-3 未命中 1 条），后续可引入 BM25+向量混合检索与 Rerank 进一步提升口语/术语跨表述召回。
- `/api/chat` 的限流使用进程内 `Map`，仅在单实例内生效；高并发场景可替换为 Redis / KV。
- 前端首次切入「研发技术」或「效果验证」时需加载 22.9MB 量化 ONNX 模型（子块向量随后缓存在 `localStorage`）；入库已通过父子切块把长文档拆为 ≤120 字重叠子块后再向量化，避免超长文本直接截断。`VEC_MIN_SCORE = 0.45` 为经验阈值，部分技术类域外问题（如编程问答）得分可能接近 0.48，需依赖提示词拒答规则做二次兜底。
