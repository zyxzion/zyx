# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Primary visitors are technical interviewers, delivery leads, and hiring managers opening the live demo link from the author's resume to evaluate practical AI delivery engineering. Secondary users are manufacturing process, maintenance, and sales-ops staff trialing lightweight diagnostic and knowledge tools.

## Product Purpose
Demonstrate an end-to-end industrial AI workbench that runs real browser-side semantic RAG (Parent-Child chunking with `bge-small-zh-v1.5` q8 ONNX) and quantitative offline evaluations without a heavy backend, while pairing with a single EdgeOne `/api/chat` proxy for live LLM streaming. Success means an interviewer immediately sees the core RAG retrieval mechanism and quantitative evidence on arrival, can test real queries and chunk citations effortlessly, and can explore all 4 scenarios without confusion.

## Positioning
Unlike mock AI demos or bloated multi-service stacks, every retrieval score in the RAG workbench is computed live inside the visitor's browser over 11 manufacturing SOP parent docs split into 22 overlapping child chunks (120-char cap + 1-sentence overlap, full parent backfill, 0.45 refusal threshold, keyword fallback), backed by reproducible Python offline benchmarks (`ml/eval_rag.py`, `ml/train_phm.py`) and zero-build static deployment.

## Operating Context
Viewed primarily on desktop/laptop browsers (1280px–1920px, including 1366/1440px office screens) and occasionally mobile phones via QR/resume link. Dual-hosted: permanent GitHub Pages interactive demo (`https://zyxzion.github.io/zyx/`, real browser BGE retrieval + local demo LLM responses) and Tencent EdgeOne Pages / local `node dev-server.js` (live `/api/chat` SSE proxy keeping `LLM_API_KEY` server-side).

## Capabilities and Constraints
- Must preserve all 4 functional domains and 8 working tools:
  1. 研发技术 (R&D / Lead focus): 工艺知识问答（本地 BGE 父子切块 RAG，支持标签筛选、命中子块与余弦相似度展示、完整父文档回填、0.45 拒答与关键词降级）+ 专利交底书初稿
  2. 效果验证 (Evaluation): PHM 异常检测与 RUL 回归离线指标表、RAG Hit@K/MRR 对比、Prompt A/B（LLM-as-Judge）、数据说明与局限
  3. 生产制造 (Production): 设备故障多轮诊断（含 4 个典型故障预设）、质检报告生成、48h 主轴振动/温度预测性维护看板与 RUL 外推
  4. 市场营销 (Marketing): 客户询盘结构化分级（JSON + 示例切换）、三渠道文案生成
- Zero-build static architecture (`public/` synced to `docs/` via `npm run sync:pages`); no React/Vite/Tailwind build step; preserve all existing DOM element IDs or update `app.js` cleanly so all 4 test suites (`test:render`, `test:api`, `test:chunker`, `test:demo`) continue to pass.
- Landing/first view should surface the core highlights first (local Parent-Child RAG Q&A + direct access to quantitative evaluation), rather than burying them behind Production.
- Must feel like a rigorous industrial AI engineering workbench — never a flashy marketing landing page.

## Evidence on Hand
- Real browser-side `bge-small-zh-v1.5` q8 ONNX model (`22.9 MB`) at `public/models/bge-small-zh-v1.5/`
- 11 manufacturing SOP parent docs (`public/data/kb.json`, avg 165 chars) split into 22 overlapping child chunks (`public/assets/chunker.js`)
- Reproducible RAG eval (`public/data/rag_eval.json`): 20 queries (6 synonym rewrites), BGE Parent-Child `Hit@1 1.000 / Hit@3 1.000 / MRR 1.000` (keyword baseline `0.950 / 1.000 / 0.975`, in-domain min cosine `0.521`)
- Synthetic 40-device PHM benchmark (`public/data/metrics.json`): GroupShuffle 28 train / 12 test, GroupKFold threshold tuning, Ridge RUL MAE `6.76h` (clearly labeled synthetic)
- Live GitHub Pages demo (`https://zyxzion.github.io/zyx/`) and open-source repo (`https://github.com/zyxzion/zyx`)

## Product Principles
- Show the real mechanism immediately: live parent-child retrieval, matched child chunks, scores, and refusal boundaries speak louder than marketing claims.
- Engineering restraint over decoration: every visual element serves scanability, state clarity, or task execution.
- Honest boundaries everywhere: clearly distinguish real browser inference, synthetic PHM data, and GitHub Pages static demo fallback.
- Preserve every workflow and responsive ergonomics across 1366px laptops and mobile screens.

## Accessibility & Inclusion
Keyboard-navigable tabs and controls (`aria-selected`, `:focus-visible`), WCAG AA contrast (>=4.5:1 body text), tabular numerals for all metrics, and `prefers-reduced-motion` respect.
