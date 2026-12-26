// 静态演示模式兜底（GitHub Pages 等无 /api/chat 代理的静态托管环境）
// RAG 向量检索仍为浏览器本地真实 BGE 父子切块推理，此处仅在无后端代理时提供基于输入/检索资料的本地演示生成。

export function isStaticDemoHost(hostname = '') {
  return /\.github\.io$/i.test(String(hostname || '').trim());
}

function getSystemAndUser(messages = []) {
  let system = '';
  let user = '';
  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'system') system = String(m.content || '');
    if (m.role === 'user') user = String(m.content || '');
  }
  return { system, user };
}

function parseRagDocs(user) {
  const docs = [];
  const re = /【资料(\d+)】([^\n]+)\n([\s\S]*?)(?=\n\n【资料\d+】|\n\n问题：|$)/g;
  let m;
  while ((m = re.exec(user)) !== null) {
    docs.push({
      idx: Number(m[1]),
      title: m[2].trim(),
      text: m[3].trim(),
    });
  }
  return docs;
}

function firstSentences(text, maxLen = 120) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const idx = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'));
  return (idx > 30 ? cut.slice(0, idx + 1) : cut + '…');
}

function buildRagReply(system, user) {
  if (user.includes('（无命中资料）')) {
    return '知识库中未检索到与该问题相关的工艺规范（最高相似度低于 0.45 拒答阈值），无法给出可靠答案，建议核对设备手册或联系工艺工程师。';
  }
  const docs = parseRagDocs(user);
  if (!docs.length) {
    return '未解析到可用参考资料，无法回答该问题，请确认知识库已加载完成。';
  }
  const isV1 = system.includes('根据提供的资料回答问题') && !system.includes('引用编号');
  const isFullRag = system.includes('控制在 250 字以内');
  if (isV1) {
    return `根据参考资料，${firstSentences(docs[0].text, 140)}`;
  }
  const lines = [
    `根据检索到的知识库资料，核心要点如下：`,
    `- **${docs[0].title}**：${firstSentences(docs[0].text, 110)} [${docs[0].idx}]`,
  ];
  if (docs[1]) {
    lines.push(`- **${docs[1].title}**：${firstSentences(docs[1].text, 90)} [${docs[1].idx}]`);
  }
  if (isFullRag) {
    lines.push('\n> 静态演示模式：上方父子切块向量检索为真实浏览器端 BGE 推理，回答基于命中父文档本地生成；接入 /api/chat 服务端代理后可启用实时大模型流式生成。');
  }
  return lines.join('\n');
}

function buildJudgeReply(user) {
  const idx = user.indexOf('待评回答：');
  const answer = idx >= 0 ? user.slice(idx) : user;
  const hasCite = /\[1\]/.test(answer);
  if (hasCite) {
    return JSON.stringify({
      traceability: 5,
      groundedness: 5,
      clarity: 5,
      comment: '完整引用资料编号且忠实于检索父文档，结构清晰（静态演示评分）。',
    });
  }
  return JSON.stringify({
    traceability: 2,
    groundedness: 4,
    clarity: 4,
    comment: '内容基本贴合资料但缺少引用编号与边界声明（静态演示评分）。',
  });
}

function buildMarketingJson(user) {
  const text = user.replace(/^询盘原文：\s*/, '').trim();
  const hasGrade = /606[13]|7075|T[456]|40×40|4040/i.test(text);
  const hasQty = /吨|件|套|用量|批|试单/.test(text);
  const hasDelivery = /交期|天内|周内|港|含税|FOB|CIF|报告|样品/.test(text);
  let level = 'C';
  let reason = '仅询价或参数信息较少，需进一步引导补充规格与用量。';
  if (hasGrade && (hasQty || hasDelivery)) {
    level = 'A';
    reason = '明确牌号/规格及用量或交期/认证要求，属于高意向技术型客户。';
  } else if (hasGrade || hasQty || hasDelivery) {
    level = 'B';
    reason = '有明确应用场景或部分参数，但关键交付信息仍不完整。';
  }
  const missing = [];
  if (!hasGrade) missing.push('具体牌号/状态与截面规格');
  if (!/公差/.test(text)) missing.push('关键公差标准');
  if (!/表面|氧化|喷涂/.test(text)) missing.push('表面处理要求');
  if (!hasQty) missing.push('采购数量或月用量');
  if (!hasDelivery) missing.push('目标交期与交付港口/条款');
  const productMatch = text.match(/606[13](?:-T\d)?|7075(?:-T\d)?/);
  const qtyMatch = text.match(/(?:年用量|月用量|试单|数量)[^\n，。；]{0,12}/);
  const delMatch = text.match(/交期[^\n，。；]{0,10}|\d+\s*天内/);
  return JSON.stringify({
    level,
    level_reason: reason,
    product: productMatch ? `${productMatch[0]} 铝型材` : '铝型材（待确认牌号）',
    spec: hasGrade ? '按询盘规格/图纸执行（详见原文）' : '待补充',
    qty: qtyMatch ? qtyMatch[0].trim() : '待补充',
    delivery: delMatch ? delMatch[0].trim() : '待补充',
    price_terms: /含税|上海港|FOB|CIF/i.test(text) ? '含税/贸易条款详见原文' : '待确认',
    missing,
    actions: level === 'A'
      ? ['24 小时内安排技术对接与正式报价', '同步准备材质证明/检测报告清单']
      : level === 'B'
        ? ['48 小时内发送技术参数确认清单', '确认试单节奏与图纸公差']
        : ['发送标准产品选型手册', '纳入季度跟进培育池'],
    reply: '感谢咨询！已收到您的需求，我们将结合牌号、公差与交付要求尽快核价并同步工艺可行性说明，如方便请补充图纸或年用量以便精准报价。',
  });
}

function buildDiagReply(user) {
  if (/液压|油温|挤压|竹节纹/.test(user)) {
    return [
      '⚠ 若油温持续超过 65℃ 或伴随异常泄压声，应立即停机卸压确认安全。',
      '最可能原因是冷却效率下降或溢流阀长期溢流，伴随油温升高和挤压速度波动。',
      '**可能原因**',
      '- 高概率：冷却水流量不足或油冷却器结垢，导致散热跟不上产热。',
      '- 中概率：液压油污染或黏度下降，比例阀响应滞后引起压力和速度波动。',
      '- 需排查：溢流阀设定偏高或泵内泄，造成无效发热。',
      '**现在做什么**',
      '1. 核对冷却水进水温度、流量及冷却器压差。',
      '2. 检查液压油位、油色及上次换油周期（常规 8000h 或按油检报告）。',
      '3. 对比溢流阀压力曲线与背压设定，必要时由设备工程师校调。',
      '**需确认**',
      '- 当前油温持续时长是多少？近期是否刚更换过液压油或滤芯？',
    ].join('\n');
  }
  if (/视觉|误报|照明|镜头/.test(user)) {
    return [
      '最可能原因是成像域偏移或阈值未随批次反光波动校准，导致合格品被误判。',
      '**可能原因**',
      '- 高概率：来料表面反光率或环境杂光变化，使局部灰度越过判定阈值。',
      '- 中概率：相机焦距轻微偏移或镜头保护玻璃存在油雾/粉尘。',
      '- 需排查：新批次零件边界特征与训练集分布不一致。',
      '**现在做什么**',
      '1. 抽检 5 张误报图与合格基准图做直方图/亮度对比。',
      '2. 擦拭光源与镜头保护片，确认支架无松动。',
      '3. 将误报样本纳入复核集，评估是否补充光照遮罩或微调阈值。',
      '**需确认**',
      '- 误报是集中在某个固定位置还是随机出现？',
    ].join('\n');
  }
  if (/刀具|蓝屑|啸叫|尺寸.*漂移/.test(user)) {
    return [
      '最可能原因是刀具已进入剧烈磨损阶段（后刀面 VB 接近或超过 0.30 mm），切削温度明显升高。',
      '**可能原因**',
      '- 高概率：刀片正常磨损到寿或切削参数偏激进，引发啸叫与切屑发蓝。',
      '- 中概率：冷却液喷嘴偏移或流量不足，散热不充分加速磨损。',
      '- 需排查：毛坯硬度批次波动或刀片锁紧力矩不足。',
      '**现在做什么**',
      '1. 立即暂停批量加工，抽检最近工件关键尺寸防止批量超差。',
      '2. 检查刀片后刀面磨损带 VB 与刀尖崩刃情况，按标准换刀并做首件检验。',
      '3. 复核切削液对刀位置及进给/转速参数，记录异常刀具编号。',
      '**需确认**',
      '- 当前刀具累计加工件数与实测 VB 值分别是多少？',
    ].join('\n');
  }
  return [
    '最可能原因是主轴轴承磨损或刀具/装夹刚性不足，伴随振纹与温升。',
    '**可能原因**',
    '- 高概率：刀具磨损或刀片松动，直接诱发高频振纹和异响。',
    '- 中概率：主轴轴承初期磨损（建议监测振动是否超过 4.5 mm/s）。',
    '- 需排查：工件装夹刚性不足或切削参数落入激振区间。',
    '**现在做什么**',
    '1. 先检查刀柄跳动与刀片锁紧状态，必要时更换刀具试切验证。',
    '2. 采集主轴空载与负载下的振动、温升数据，与基准值比对。',
    '3. 若振动 ≥ 4.5 mm/s 且伴随温升异响，停机安排授权工程师检修轴承。',
    '**需确认**',
    '- 异响在空转时是否就存在，还是仅在切削加载时出现？',
  ].join('\n');
}

function buildQcReply(user) {
  const batch = (user.match(/【批次\/产品】([^\n]+)/) || [])[1] || '当前批次';
  return [
    '判定：返工（存在尺寸超差与集中性划伤，建议隔离复检后处置）。',
    '一、批次判定',
    `- 批次 ${batch.trim()} 出现关键尺寸超差且呈漂移趋势，不得直接放行。`,
    '- 让步接收须经质量部与客户双方书面确认，禁止口头放行。',
    '二、缺陷统计',
    '- 缺陷按记录归类为尺寸超差、表面划伤、气孔与位置度超差；占比与分母口径需补充全检数复核。',
    '- 划伤集中于同一腔位，具有明显位置相关性。',
    '三、原因分析',
    '- 尺寸连续缓慢增大提示刀具磨损或热变形补偿未及时跟进。',
    '- 同腔位划伤优先怀疑工装异物、定位面毛刺或周转器具擦伤。',
    '四、处置建议',
    '- 立即停机复核刀具磨损与补偿值，排查对应腔位工装并做 100% 关键尺寸复检。',
    '- 气孔项需补充评级标准（如 ASTM E505）确认是否超限。',
  ].join('\n');
}

function buildPhmReply() {
  return [
    '决策：48h 内计划维护（主轴振动已越过 4.5 mm/s 预警线且末 14h 持续上行）。',
    '一、数据判读',
    '- 末段振动已突破 4.5 mm/s 预警阈值，温升同步逼近/进入预警区间。',
    '- 线性外推仅作短期参考，高负载切换时需关注加速度变化（置信度：中）。',
    '二、决策依据',
    '- 振动与温度同步抬升符合轴承退化或动平衡劣化特征。',
    '- 若继续带病运行，存在触发 7.1 mm/s 停机线与批量表面振纹风险。',
    '三、建议动作',
    '- 排产窗口内安排停机检查主轴轴承游隙、润滑状态与刀柄动平衡。',
    '- 加密每 2h 巡检采样，若连续超 6.5 mm/s 或温升突跳立即提前停机。',
  ].join('\n');
}

function buildCopyReply(user) {
  const topic = user.replace(/^产品与卖点：/, '').trim() || '6061-T6 精密铝型材';
  return [
    '## 官网产品页',
    `面向自动化与工业结构场景，围绕「${firstSentences(topic, 40)}」提供稳定牌号与公差控制方案。每批次支持力学性能与外观抽检记录追溯，兼顾装配一致性与交期确定性，欢迎提交图纸获取工艺可行性评估。`,
    '## 微信朋友圈',
    `做结构件最怕公差飘、交期拖。围绕「${firstSentences(topic, 32)}」这一批已完成参数核验与质检留档，需要样品或选型表的朋友欢迎私信。`,
    '## 客户邮件',
    '主题：关于精密铝型材方案及技术参数确认的说明',
    `您好！针对贵司关注的「${firstSentences(topic, 36)}」，我方已整理材质证明与检测流程供参考。如方便，请告知具体规格、公差及目标交期，我们将在 24 小时内反馈正式方案与报价。`,
  ].join('\n');
}

function buildPatentReply(user) {
  const rec = user.replace(/^实验记录：\s*/, '').trim();
  return [
    '## 一、技术领域',
    '- 本发明涉及铝合金挤压型材热处理工艺控制领域。',
    '## 二、技术问题',
    '- 现有方案在淬火降温阶段易产生较大残余变形或硬度波动，难以同时兼顾尺寸精度与力学性能。',
    '## 三、技术方案',
    `- 基于实验记录（${firstSentences(rec, 60)}），通过协同控制淬火水温与转移时间实现变形抑制。`,
    '- 关键参数上限与下限窗口边界：待研发补充（如水温公差、壁厚范围）。',
    '## 四、有益效果',
    '- 较对照试验显著降低淬火后变形量，同时保持目标硬度合格（具体数据见原始记录）。',
    '## 五、实施例',
    '- 实施例 1–4 按实验记录中的不同水温与转移时间组合一一对应对比验证。',
    '## 六、可替代方案与规避设计建议',
    '- 可补充喷雾淬火或分段控温方案作为替代；核心工艺窗口建议评估采用专利与技术秘密组合保护。',
  ].join('\n');
}

export function buildDemoReply({ messages = [], jsonMode = false } = {}) {
  const { system, user } = getSystemAndUser(messages);
  if (system.includes('traceability') && jsonMode) return buildJudgeReply(user);
  if (user.startsWith('参考资料：') || system.includes('检索增强生成')) return buildRagReply(system, user);
  if (system.includes('level_reason') || (jsonMode && user.includes('询盘原文'))) return buildMarketingJson(user);
  if (system.includes('产线设备维修助手')) return buildDiagReply(user);
  if (system.includes('质检报告')) return buildQcReply(user);
  if (system.includes('预测性维护（PHM）')) return buildPhmReply();
  if (system.includes('官网产品页')) return buildCopyReply(user);
  if (system.includes('专利交底书')) return buildPatentReply(user);
  return '当前为静态演示模式，暂未接入实时大模型代理（/api/chat）。如需体验完整流式问答，请在本地运行 node dev-server.js 或部署至 EdgeOne Pages。';
}

export async function streamDemoLLM({ messages, onDelta, signal, jsonMode, delayMs = 12 } = {}) {
  const full = buildDemoReply({ messages, jsonMode });
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const chunkSize = jsonMode ? full.length : 10;
  for (let i = 0; i < full.length; i += chunkSize) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const piece = full.slice(i, i + chunkSize);
    if (onDelta) onDelta(piece);
    if (delayMs > 0 && i + chunkSize < full.length) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  return full;
}
