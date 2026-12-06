import { handleRequest } from './core.js';
import { createNodeStorage } from './node-storage.js';

export function buildNodeContext(env = process.env) {
  const platform = env.VERCEL
    ? 'Vercel'
    : env.RENDER
      ? 'Render'
      : 'Node.js';

  return {
    storage: createNodeStorage(env),
    config: {
      platform,
      telegramBotToken: env.TELEGRAM_BOT_TOKEN || '',
      telegramChatId: env.TELEGRAM_CHAT_ID || '',
      adminPassword: env.ADMIN_PASSWORD || '',
      cronSecret: env.CRON_SECRET || '',
    },
  };
}

async function readNodeBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;

  // Vercel may pre-parse req.body before passing req to the handler
  if (req.body !== undefined) {
    if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
      return req.body;
    }
    return JSON.stringify(req.body);
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

export async function nodeRequestHandler(req, res, ctxOverride = null) {
  const ctx = ctxOverride || buildNodeContext(process.env);
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const fullUrl = `${proto}://${host}${req.url || '/'}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers || {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      value.forEach((v) => headers.append(key, v));
    } else {
      headers.set(key, value);
    }
  }

  const body = await readNodeBody(req);
  const webRequest = new Request(fullUrl, {
    method: req.method || 'GET',
    headers,
    body,
  });

  const webResponse = await handleRequest(webRequest, ctx);

  res.statusCode = webResponse.status;
  webResponse.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });

  const arrayBuffer = await webResponse.arrayBuffer();
  res.end(Buffer.from(arrayBuffer));
}
