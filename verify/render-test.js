// renderMD 单元测试：格式、边界与 XSS 防护（零依赖；若装有 jsdom 会追加 DOM 节点断言）
// 运行：node verify/render-test.js
import { renderMD } from '../public/assets/markdown.js';

let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra ? '  -> ' + extra : ''));
  }
}

console.log('=== 格式渲染 ===');
let r;
r = renderMD('### 问题分析');
ok('三级标题 -> md-h3', r.includes('md-h md-h3') && r.includes('问题分析'), r);

r = renderMD('- 轴承磨损\n- 润滑异常');
ok('无序列表', r.includes('<ul><li>轴承磨损</li><li>润滑异常</li></ul>'), r);

r = renderMD('1. 断电停机\n2. 手动盘车');
ok('有序列表', r.includes('<ol><li>断电停机</li><li>手动盘车</li></ol>'), r);

r = renderMD('**高概率**：轴承损坏');
ok('加粗', r.includes('<strong>高概率</strong>'), r);

r = renderMD('第一段\n---\n第二段');
ok('分隔线 -> hr', r.includes('<hr>'), r);

r = renderMD('| 项 | 值 |\n|---|---|\n| 温度 | 78℃ |');
ok('表格', r.includes('<table>') && r.includes('<th>项</th>') && r.includes('<td>78℃</td>'), r);

r = renderMD('> 正常范围 30~60℃');
ok('引用块', r.includes('md-quote'), r);

r = renderMD('⚠ 轴承温度 >90℃ 立即停机断电');
ok('安全行高亮', r.includes('md-warn'), r);

r = renderMD('行内 `json_object` 参数');
ok('行内代码', r.includes('<code>json_object</code>'), r);

r = renderMD('```\ncode line\n```');
ok('代码块', r.includes('md-code') && r.includes('code line'), r);

console.log('=== 边界情况 ===');
r = renderMD('');
ok('空字符串 -> 空', r === '', r);

r = renderMD('    ');
ok('纯空白 -> 空', r === '', r);

r = renderMD('主轴转速 1.5 万转');
ok('小数不被当成有序列表', !r.includes('<ol>'), r);

r = renderMD('成本 2、3 千');
ok('顿号数字不误判（无空格）', r.includes('md-p'), r);

console.log('=== XSS 防护 ===');
const ALLOWED_TAGS = new Set([
  'div', 'ul', 'ol', 'li', 'strong', 'code', 'pre', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td'
]);

const attacks = [
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '"><svg onload=alert(1)>',
  '<a href="javascript:alert(1)">点我</a>',
  '- <iframe src="javascript:alert(1)"></iframe>',
  '**<img src=x onerror=alert(1)>**',
  '`<script>alert(1)</script>`',
  '| <img src=x onerror=alert(1)> | b |\n|---|---|\n| c | d |',
  '⚠ <img src=x onerror=alert(1)>',
  '### <script>alert(1)</script>',
  '> <iframe src="javascript:alert(1)">',
];

function checkMarkupSafe(html) {
  const tagRe = /<\/?([a-zA-Z0-9]+)([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2] || '';
    if (!ALLOWED_TAGS.has(tag)) return `非法标签 <${tag}>`;
    if (/\s+on[a-z]+\s*=/i.test(attrs) || /javascript:/i.test(attrs)) return `危险属性 ${attrs}`;
  }
  return null;
}

let jsdomHost = null;
try {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
  jsdomHost = dom.window.document.createElement('div');
} catch {
  // 无 jsdom 时使用标签白名单校验
}

for (const a of attacks) {
  const html = renderMD(a);
  const bad = checkMarkupSafe(html);
  let domErr = null;
  if (jsdomHost) {
    jsdomHost.innerHTML = html;
    const dangerous = jsdomHost.querySelectorAll('img,script,iframe,svg,object,embed,a,link,style,form');
    const hasHandler = [...jsdomHost.querySelectorAll('*')].some(el =>
      [...el.attributes].some(at => /^on/i.test(at.name) || /javascript:/i.test(at.value)));
    if (dangerous.length || hasHandler) domErr = `DOM 节点=${dangerous.length} 事件=${hasHandler}`;
    jsdomHost.innerHTML = '';
  }
  ok('无可执行节点: ' + a.slice(0, 30).replace(/\n/g, ' '), !bad && !domErr, bad || domErr);
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败${jsdomHost ? '（含 jsdom）' : '（标签白名单模式）'} ===`);
process.exit(fail ? 1 : 0);
