// renderMD 渲染器单元测试：格式正确性 + XSS 防护
// 运行：npm i jsdom && node verify/render-test.js
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const APP = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(APP, 'utf-8');

// 从页面中截取 esc + renderMD 定义（在 window 作用域执行，esc 才能用到 document）
const start = html.indexOf('function esc(s){');
const end = html.indexOf('/* 流式渲染：');
if (start < 0 || end < 0) { console.error('FAIL: 未能定位 renderMD 代码块'); process.exit(1); }
const code = html.slice(start, end);

const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
dom.window.eval(code);
const renderMD = dom.window.renderMD;
if (typeof renderMD !== 'function') { console.error('FAIL: renderMD 未挂载到 window'); process.exit(1); }

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  -> ' + extra : '')); }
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
// 判定标准：把渲染结果真正塞进 DOM，检查是否生成了可执行节点或事件属性。
// 单纯检查文本里有没有 "javascript:" 字样会误报——转义后的 &lt;a ...&gt; 是无害纯文本。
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
const host = dom.window.document.createElement('div');
for (const a of attacks) {
  host.innerHTML = renderMD(a);
  const dangerous = host.querySelectorAll('img,script,iframe,svg,object,embed,a,link,style,form');
  const hasHandler = [...host.querySelectorAll('*')].some(el =>
    [...el.attributes].some(at => /^on/i.test(at.name) || /javascript:/i.test(at.value)));
  ok('无可执行节点: ' + a.slice(0, 30).replace(/\n/g, ' '), dangerous.length === 0 && !hasHandler,
    '节点=' + dangerous.length + ' 事件属性=' + hasHandler + ' | ' + host.innerHTML.slice(0, 90));
  host.innerHTML = '';
}

console.log('\n=== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ===');
process.exit(fail ? 1 : 0);
