const HTML_ESC = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, ch => HTML_ESC[ch]);
}

// 所有文本先转义再套白名单标签，避免模型输出进入 HTML 解析路径
export function renderMD(src) {
  const raw = String(src == null ? '' : src).replace(/\r\n/g, '\n');
  if (!raw.trim()) return '';
  const lines = raw.split('\n');
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  let out = '';
  let list = '';
  let fence = false;
  const closeList = () => {
    if (list) {
      out += `</${list}>`;
      list = '';
    }
  };
  const openList = tag => {
    if (list !== tag) {
      closeList();
      out += `<${tag}>`;
      list = tag;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();

    if (/^```/.test(t)) {
      if (!fence) {
        closeList();
        fence = true;
        out += '<pre class="md-code"><code>';
      } else {
        fence = false;
        out += '</code></pre>';
      }
      continue;
    }
    if (fence) {
      out += esc(line) + '\n';
      continue;
    }

    if (/^\|.*\|$/.test(t) && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
      closeList();
      const cells = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      out += '<table><thead><tr>' + cells(t).map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
      i += 2;
      while (i < lines.length && /^\|/.test(lines[i].trim())) {
        out += '<tr>' + cells(lines[i]).map(c => `<td>${inline(c)}</td>`).join('') + '</tr>';
        i++;
      }
      i--;
      out += '</tbody></table>';
      continue;
    }

    if (!t) {
      closeList();
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      closeList();
      out += '<hr>';
      continue;
    }

    const h = t.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      closeList();
      const lv = Math.min(h[1].length, 6);
      out += `<div class="md-h md-h${lv}">${inline(h[2])}</div>`;
      continue;
    }

    if (/^[⚠🔴⛔]/.test(t)) {
      closeList();
      out += `<div class="md-warn">${inline(t)}</div>`;
      continue;
    }

    const ul = t.match(/^[-*+•]\s+(.*)$/);
    if (ul) {
      openList('ul');
      out += `<li>${inline(ul[1])}</li>`;
      continue;
    }

    const ol = t.match(/^(\d{1,2})[.、)](?!\d)\s*(.*)$/);
    if (ol) {
      openList('ol');
      out += `<li>${inline(ol[2])}</li>`;
      continue;
    }

    const qt = t.match(/^>\s?(.*)$/);
    if (qt) {
      closeList();
      out += `<div class="md-quote">${inline(qt[1])}</div>`;
      continue;
    }

    closeList();
    out += `<div class="md-p">${inline(t)}</div>`;
  }

  if (fence) out += '</code></pre>';
  closeList();
  return out;
}

// 90ms 节流整段重绘，避免流式输出逐 token 重建 DOM
export function streamTo(el, onPaint) {
  let buf = '';
  let timer = null;
  const paint = () => {
    timer = null;
    el.innerHTML = renderMD(buf);
    if (onPaint) onPaint();
  };
  return {
    push(t) {
      buf += t;
      if (!timer) timer = setTimeout(paint, 90);
    },
    flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      paint();
    },
    get text() {
      return buf;
    }
  };
}

export function parseJSONLoose(text) {
  let t = (text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  if (s >= 0 && e > s) t = t.slice(s, e + 1);
  return JSON.parse(t);
}
