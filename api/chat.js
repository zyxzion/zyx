const DEFAULT_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4';
const DEFAULT_MODEL = 'glm-4-flash';
const MAX_MESSAGES = 20;
const MAX_TOTAL_CHARS = 24000;
const MAX_TOKENS = 1200;
const RATE_LIMIT_MAX = 40;
const RATE_LIMIT_WINDOW_MS = 60_000;
const ALLOWED_ROLES = new Set(['system', 'user', 'assistant']);

// shortcut: 进程内限流仅对单实例有效，高并发时换 Upstash Redis
const rateBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start >= RATE_LIMIT_WINDOW_MS) {
    if (rateBuckets.size > 2000) {
      for (const [k, v] of rateBuckets) {
        if (now - v.start >= RATE_LIMIT_WINDOW_MS) rateBuckets.delete(k);
      }
    }
    rateBuckets.set(ip, { start: now, count: 1 });
    return true;
  }
  if (bucket.count >= RATE_LIMIT_MAX) return false;
  bucket.count += 1;
  return true;
}

function getClientIp(request) {
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return request.headers.get('x-real-ip') || 'local';
}

function isOriginAllowed(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (originUrl.hostname === 'localhost' || originUrl.hostname === '127.0.0.1') {
    return true;
  }
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  return Boolean(host) && originUrl.host === host;
}

function jsonError(status, message) {
  return Response.json({ error: message }, { status });
}

function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return 'messages 必须是非空数组';
  }
  if (messages.length > MAX_MESSAGES) {
    return `messages 数量不能超过 ${MAX_MESSAGES}`;
  }
  let total = 0;
  for (const m of messages) {
    if (!m || typeof m !== 'object' || !ALLOWED_ROLES.has(m.role) || typeof m.content !== 'string') {
      return 'messages 格式不正确';
    }
    total += m.content.length;
    if (total > MAX_TOTAL_CHARS) {
      return `请求内容过长（上限 ${MAX_TOTAL_CHARS} 字符）`;
    }
  }
  return null;
}

export async function GET() {
  return Response.json({
    ok: Boolean(process.env.LLM_API_KEY),
    model: process.env.LLM_MODEL || DEFAULT_MODEL
  });
}

export async function POST(request) {
  if (!isOriginAllowed(request)) {
    return jsonError(403, 'Origin not allowed');
  }
  const apiKey = process.env.LLM_API_KEY;
  if (!apiKey) {
    return jsonError(503, '服务端未配置 LLM_API_KEY，请在环境变量中设置');
  }
  if (!checkRateLimit(getClientIp(request))) {
    return jsonError(429, '请求过于频繁，请稍后再试');
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, '请求体不是有效 JSON');
  }

  const invalid = validateMessages(body?.messages);
  if (invalid) return jsonError(400, invalid);

  const baseUrl = (process.env.LLM_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const model = process.env.LLM_MODEL || DEFAULT_MODEL;
  const payload = {
    model,
    messages: body.messages.map(({ role, content }) => ({ role, content })),
    stream: true,
    max_tokens: MAX_TOKENS
  };
  if (body.jsonMode === true) {
    payload.response_format = { type: 'json_object' };
  }

  try {
    const upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload),
      signal: request.signal
    });

    if (!upstream.ok) {
      const snippet = (await upstream.text()).slice(0, 300);
      console.error('[api/chat] upstream error', upstream.status, snippet);
      const status = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
      return jsonError(status, `上游模型服务返回异常（HTTP ${upstream.status}）`);
    }

    return new Response(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no'
      }
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      return new Response(null, { status: 499 });
    }
    console.error('[api/chat] error:', err?.message || err);
    return jsonError(502, '模型服务连接失败，请稍后重试');
  }
}
