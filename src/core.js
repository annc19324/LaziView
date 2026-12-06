/**
 * LaziView - Runtime-Agnostic Core Engine
 * Supports Cloudflare Workers, Render (Node.js), and Vercel (Serverless).
 */

const MAX_HISTORY = 90;
const MAX_INCIDENTS = 100;
const REQUEST_TIMEOUT_MS = 15000;

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function createDefaultMonitors() {
  const now = new Date().toISOString();
  return [
    {
      id: 'lazi-ai-lopyu32',
      name: 'Lazi Profile - ai.lopyu32',
      url: 'https://lazi.vn/user/ai.lopyu32',
      createdAt: now,
      status: 'UNKNOWN',
      lastStatusCode: null,
      lastResponseTime: null,
      lastCheckedAt: null,
      lastError: null,
      downSince: null,
      history: [],
    },
    {
      id: 'lazi-annc19324',
      name: 'Lazi Profile - annc19324',
      url: 'https://lazi.vn/user/annc19324',
      createdAt: now,
      status: 'UNKNOWN',
      lastStatusCode: null,
      lastResponseTime: null,
      lastCheckedAt: null,
      lastError: null,
      downSince: null,
      history: [],
    },
  ];
}

// ============================================================================
// State Helpers
// ============================================================================

export async function loadState(storage) {
  const raw = await storage.get();
  if (raw && Array.isArray(raw.monitors)) {
    return {
      monitors: raw.monitors,
      incidents: Array.isArray(raw.incidents) ? raw.incidents : [],
      lastCronRun: raw.lastCronRun || null,
    };
  }

  const initialState = {
    monitors: createDefaultMonitors(),
    incidents: [],
    lastCronRun: null,
  };
  await storage.put(initialState);
  return initialState;
}

export async function saveState(storage, state) {
  await storage.put(state);
}

// ============================================================================
// Health Check Engine (GET + Chrome UA + 15s Timeout + Smart CF Detection)
// ============================================================================

export async function checkSingleUrl(url) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();

  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': CHROME_USER_AGENT,
        Accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    });

    const responseTime = Date.now() - startedAt;
    const statusCode = response.status;
    const serverHeader = (response.headers.get('server') || '').toLowerCase();
    const cfMitigated = response.headers.get('cf-mitigated');

    // Release body stream cleanly
    if (response.body) {
      try {
        await response.body.cancel();
      } catch {
        // ignore cancel errors
      }
    }

    // Smart Status Classification
    if (statusCode >= 200 && statusCode <= 299) {
      return {
        status: 'UP',
        statusCode,
        responseTime,
        checkedAt,
        error: null,
      };
    }

    const isCloudflareChallenge =
      (statusCode === 403 && (serverHeader.includes('cloudflare') || Boolean(cfMitigated))) ||
      ((statusCode === 503 || statusCode === 429) && Boolean(cfMitigated));

    if (isCloudflareChallenge) {
      return {
        status: 'CF_SHIELDED',
        statusCode,
        responseTime,
        checkedAt,
        error: cfMitigated
          ? `Cloudflare Shield (${cfMitigated})`
          : 'Cloudflare Shield (server: cloudflare)',
      };
    }

    if (statusCode >= 500) {
      return {
        status: 'DOWN',
        statusCode,
        responseTime,
        checkedAt,
        error: `HTTP ${statusCode} Server Error`,
      };
    }

    return {
      status: 'DOWN',
      statusCode,
      responseTime,
      checkedAt,
      error: `HTTP ${statusCode}`,
    };
  } catch (err) {
    const responseTime = Date.now() - startedAt;
    const isTimeout = err && err.name === 'AbortError';
    return {
      status: 'DOWN',
      statusCode: 0,
      responseTime,
      checkedAt,
      error: isTimeout ? `Timeout (> ${REQUEST_TIMEOUT_MS / 1000}s)` : err?.message || 'Network Error',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

// ============================================================================
// Telegram Alerting
// ============================================================================

function formatDuration(ms) {
  if (!ms || ms < 0) return '0 giây';
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const parts = [];
  if (days > 0) parts.push(`${days} ngày`);
  if (hours > 0) parts.push(`${hours} giờ`);
  if (mins > 0) parts.push(`${mins} phút`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs} giây`);
  return parts.join(' ');
}

function formatTimeVN(isoString) {
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(isoString));
  } catch {
    return isoString;
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function sendTelegramMessage(config, text) {
  const token = config.telegramBotToken;
  const chatId = config.telegramChatId;
  if (!token || !chatId) {
    return { sent: false, reason: 'TELEGRAM_BOT_TOKEN hoặc TELEGRAM_CHAT_ID chưa được cấu hình' };
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      console.error('Telegram API error:', res.status, errBody);
      return { sent: false, reason: `Telegram HTTP ${res.status}: ${errBody}` };
    }
    return { sent: true };
  } catch (err) {
    console.error('Telegram send failed:', err);
    return { sent: false, reason: err?.message || 'Telegram request failed' };
  }
}

async function notifyTransition(config, monitor, prevStatus, checkResult, downtimeDurationMs) {
  const isNowDown = checkResult.status === 'DOWN';
  const wasHealthy = prevStatus === 'UP' || prevStatus === 'CF_SHIELDED';
  const wasDown = prevStatus === 'DOWN';
  const isNowHealthy = checkResult.status === 'UP' || checkResult.status === 'CF_SHIELDED';

  if (wasHealthy && isNowDown) {
    const msg = [
      `🚨 <b>[LaziView] CẢNH BÁO SỰ CỐ (DOWN)</b>`,
      ``,
      `🌐 <b>Website:</b> ${escapeHtml(monitor.name)}`,
      `🔗 <b>URL:</b> ${escapeHtml(monitor.url)}`,
      `📊 <b>Trạng thái:</b> <code>${prevStatus}</code> → <code>DOWN</code>`,
      `🔢 <b>Mã HTTP:</b> <code>${checkResult.statusCode || 'N/A'}</code>`,
      `⚡ <b>Phản hồi:</b> ${checkResult.responseTime} ms`,
      `❗ <b>Chi tiết:</b> ${escapeHtml(checkResult.error || 'Không thể kết nối')}`,
      `🕒 <b>Thời gian:</b> ${formatTimeVN(checkResult.checkedAt)} (UTC+7)`,
    ].join('\n');

    await sendTelegramMessage(config, msg);
    return 'DOWN';
  }

  if (wasDown && isNowHealthy) {
    const badge = checkResult.status === 'UP' ? '✅ KHÔI PHỤC (UP)' : '🛡️ KHÔI PHỤC (CF_SHIELDED)';
    const msg = [
      `${badge} <b>[LaziView]</b>`,
      ``,
      `🌐 <b>Website:</b> ${escapeHtml(monitor.name)}`,
      `🔗 <b>URL:</b> ${escapeHtml(monitor.url)}`,
      `📊 <b>Trạng thái:</b> <code>DOWN</code> → <code>${checkResult.status}</code>`,
      `🔢 <b>Mã HTTP:</b> <code>${checkResult.statusCode}</code>`,
      `⚡ <b>Phản hồi:</b> ${checkResult.responseTime} ms`,
      `⏱️ <b>Thời gian gián đoạn:</b> ${formatDuration(downtimeDurationMs)}`,
      `🕒 <b>Khôi phục lúc:</b> ${formatTimeVN(checkResult.checkedAt)} (UTC+7)`,
    ].join('\n');

    await sendTelegramMessage(config, msg);
    return 'RECOVERED';
  }

  return null;
}

// ============================================================================
// Core Check Runner
// ============================================================================

export async function runMonitorChecks(ctx, targetMonitorId = null, isCron = false) {
  const { storage, config } = ctx;
  const state = await loadState(storage);
  const targets = targetMonitorId
    ? state.monitors.filter((m) => m.id === targetMonitorId)
    : state.monitors;

  if (targetMonitorId && targets.length === 0) {
    return { notFound: true, state };
  }

  const results = await Promise.all(
    targets.map(async (monitor) => {
      const result = await checkSingleUrl(monitor.url);
      return { monitor, result };
    })
  );

  for (const { monitor, result } of results) {
    const prevStatus = monitor.status || 'UNKNOWN';
    let downtimeDurationMs = null;

    if (result.status === 'DOWN') {
      if (prevStatus !== 'DOWN') {
        monitor.downSince = result.checkedAt;
      }
    } else if (prevStatus === 'DOWN' && monitor.downSince) {
      downtimeDurationMs = new Date(result.checkedAt).getTime() - new Date(monitor.downSince).getTime();
      monitor.downSince = null;
    }

    monitor.status = result.status;
    monitor.lastStatusCode = result.statusCode;
    monitor.lastResponseTime = result.responseTime;
    monitor.lastCheckedAt = result.checkedAt;
    monitor.lastError = result.error;

    if (!Array.isArray(monitor.history)) {
      monitor.history = [];
    }
    monitor.history.push(result);
    if (monitor.history.length > MAX_HISTORY) {
      monitor.history = monitor.history.slice(monitor.history.length - MAX_HISTORY);
    }

    const transitionType = await notifyTransition(
      config,
      monitor,
      prevStatus,
      result,
      downtimeDurationMs
    );

    if (transitionType) {
      state.incidents.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        monitorId: monitor.id,
        monitorName: monitor.name,
        url: monitor.url,
        type: transitionType,
        fromStatus: prevStatus,
        toStatus: result.status,
        statusCode: result.statusCode,
        responseTime: result.responseTime,
        error: result.error,
        durationMs: downtimeDurationMs,
        timestamp: result.checkedAt,
      });

      if (state.incidents.length > MAX_INCIDENTS) {
        state.incidents = state.incidents.slice(0, MAX_INCIDENTS);
      }
    }
  }

  if (isCron) {
    state.lastCronRun = new Date().toISOString();
  }

  await saveState(storage, state);
  return { notFound: false, state };
}

// ============================================================================
// HTTP Helpers & Auth
// ============================================================================

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function buildDashboardPayload(state, ctx) {
  const { config, storage } = ctx;
  const monitors = state.monitors.map((m) => {
    const history = Array.isArray(m.history) ? m.history : [];
    const total = history.length;
    const healthyCount = history.filter(
      (h) => h.status === 'UP' || h.status === 'CF_SHIELDED'
    ).length;
    const uptimePercent = total > 0 ? Number(((healthyCount / total) * 100).toFixed(2)) : null;

    const validLatencies = history
      .map((h) => h.responseTime)
      .filter((v) => typeof v === 'number' && v >= 0);
    const avgResponseTime =
      validLatencies.length > 0
        ? Math.round(validLatencies.reduce((a, b) => a + b, 0) / validLatencies.length)
        : null;

    return {
      ...m,
      uptimePercent,
      avgResponseTime,
    };
  });

  const counts = {
    total: monitors.length,
    up: monitors.filter((m) => m.status === 'UP').length,
    cfShielded: monitors.filter((m) => m.status === 'CF_SHIELDED').length,
    down: monitors.filter((m) => m.status === 'DOWN').length,
    unknown: monitors.filter((m) => !['UP', 'CF_SHIELDED', 'DOWN'].includes(m.status)).length,
  };

  let overallStatus = 'OPERATIONAL';
  if (counts.down > 0) {
    overallStatus = 'DEGRADED';
  } else if (counts.cfShielded > 0) {
    overallStatus = 'SHIELDED';
  } else if (counts.total === 0 || counts.unknown === counts.total) {
    overallStatus = 'PENDING';
  }

  return {
    overallStatus,
    counts,
    lastCronRun: state.lastCronRun,
    telegramConfigured: Boolean(config.telegramBotToken && config.telegramChatId),
    authRequired: Boolean(config.adminPassword),
    platform: config.platform || 'Unknown',
    storage: {
      mode: storage.mode,
      label: storage.label,
      persistent: storage.persistent,
    },
    monitors,
    incidents: state.incidents || [],
    serverTime: new Date().toISOString(),
  };
}

function generateId(url) {
  const slug = url
    .replace(/^https?:\/\//i, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 28);
  const rand = Math.random().toString(36).slice(2, 7);
  return `${slug || 'monitor'}-${rand}`;
}

function isAdminAuthorized(request, config) {
  if (!config.adminPassword) return true;
  const headerPass = request.headers.get('x-admin-password') || '';
  const authHeader = request.headers.get('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  return headerPass === config.adminPassword || bearer === config.adminPassword;
}

function isCronAuthorized(request, url, config) {
  if (!config.cronSecret) return true;
  const authHeader = request.headers.get('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const querySecret = url.searchParams.get('secret') || '';
  return bearer === config.cronSecret || querySecret === config.cronSecret;
}

function parseValidHttpUrl(rawUrl) {
  try {
    const parsed = new URL((rawUrl || '').trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// ============================================================================
// Main Request Router (Standard Fetch Request -> Response)
// ============================================================================

export async function handleRequest(request, ctx) {
  const { storage, config } = ctx;
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  try {
    // Serve Dashboard UI
    if (method === 'GET' && (pathname === '/' || pathname === '/index.html' || pathname === '/api/index')) {
      return new Response(renderDashboardHTML(), {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      });
    }

    // GET /api/health - Healthcheck for Render / uptime probes
    if (method === 'GET' && pathname === '/api/health') {
      return jsonResponse({
        ok: true,
        platform: config.platform || 'Unknown',
        storage: storage.label,
        time: new Date().toISOString(),
      });
    }

    // GET/POST /api/cron - Cron trigger endpoint for Vercel Cron or external schedulers
    if ((method === 'GET' || method === 'POST') && pathname === '/api/cron') {
      if (!isCronAuthorized(request, url, config)) {
        return jsonResponse({ error: 'Unauthorized cron request.' }, 401);
      }
      const { state } = await runMonitorChecks(ctx, null, true);
      return jsonResponse({
        ok: true,
        checked: state.monitors.length,
        lastCronRun: state.lastCronRun,
      });
    }

    // GET /api/monitors - Fetch full dashboard data
    if (method === 'GET' && pathname === '/api/monitors') {
      const state = await loadState(storage);
      return jsonResponse(buildDashboardPayload(state, ctx));
    }

    // POST /api/auth/verify - Verify admin password
    if (method === 'POST' && pathname === '/api/auth/verify') {
      if (!config.adminPassword) {
        return jsonResponse({ ok: true, authRequired: false });
      }
      if (!isAdminAuthorized(request, config)) {
        return jsonResponse({ error: 'Mật khẩu quản trị không đúng.' }, 401);
      }
      return jsonResponse({ ok: true, authRequired: true });
    }

    // All mutating/action endpoints below check ADMIN_PASSWORD if configured
    const isProtectedAction =
      (method === 'POST' &&
        (pathname === '/api/monitors' ||
          pathname === '/api/check' ||
          pathname.startsWith('/api/check/') ||
          pathname === '/api/test-telegram')) ||
      ((method === 'PUT' || method === 'DELETE') && pathname.startsWith('/api/monitors/'));

    if (isProtectedAction && !isAdminAuthorized(request, config)) {
      return jsonResponse(
        { error: 'Cần nhập mật khẩu quản trị để thực hiện thao tác này.', authRequired: true },
        401
      );
    }

    // POST /api/monitors - Add a new monitor URL
    if (method === 'POST' && pathname === '/api/monitors') {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Payload JSON không hợp lệ.' }, 400);
      }

      const parsedUrl = parseValidHttpUrl(body?.url);
      if (!parsedUrl) {
        return jsonResponse(
          { error: 'URL không hợp lệ. Vui lòng nhập URL bắt đầu bằng http:// hoặc https://' },
          400
        );
      }

      const normalizedUrl = parsedUrl.toString();
      const name = (body?.name || '').trim() || parsedUrl.hostname + parsedUrl.pathname.replace(/\/$/, '');

      const state = await loadState(storage);
      if (state.monitors.some((m) => m.url.toLowerCase() === normalizedUrl.toLowerCase())) {
        return jsonResponse({ error: 'URL này đã tồn tại trong danh sách giám sát.' }, 409);
      }

      const newMonitor = {
        id: generateId(normalizedUrl),
        name: name.slice(0, 80),
        url: normalizedUrl,
        createdAt: new Date().toISOString(),
        status: 'UNKNOWN',
        lastStatusCode: null,
        lastResponseTime: null,
        lastCheckedAt: null,
        lastError: null,
        downSince: null,
        history: [],
      };

      const firstCheck = await checkSingleUrl(normalizedUrl);
      newMonitor.status = firstCheck.status;
      newMonitor.lastStatusCode = firstCheck.statusCode;
      newMonitor.lastResponseTime = firstCheck.responseTime;
      newMonitor.lastCheckedAt = firstCheck.checkedAt;
      newMonitor.lastError = firstCheck.error;
      if (firstCheck.status === 'DOWN') {
        newMonitor.downSince = firstCheck.checkedAt;
      }
      newMonitor.history.push(firstCheck);

      state.monitors.push(newMonitor);
      await saveState(storage, state);

      return jsonResponse(
        {
          message: 'Đã thêm URL giám sát thành công.',
          monitor: newMonitor,
          data: buildDashboardPayload(state, ctx),
        },
        201
      );
    }

    // PUT /api/monitors/:id - Edit monitor name or URL
    if (method === 'PUT' && pathname.startsWith('/api/monitors/')) {
      const id = decodeURIComponent(pathname.replace('/api/monitors/', '')).trim();
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Payload JSON không hợp lệ.' }, 400);
      }

      const parsedUrl = parseValidHttpUrl(body?.url);
      if (!parsedUrl) {
        return jsonResponse(
          { error: 'URL không hợp lệ. Vui lòng nhập URL bắt đầu bằng http:// hoặc https://' },
          400
        );
      }

      const normalizedUrl = parsedUrl.toString();
      const state = await loadState(storage);
      const monitor = state.monitors.find((m) => m.id === id);
      if (!monitor) {
        return jsonResponse({ error: 'Không tìm thấy monitor cần sửa.' }, 404);
      }

      if (
        state.monitors.some(
          (m) => m.id !== id && m.url.toLowerCase() === normalizedUrl.toLowerCase()
        )
      ) {
        return jsonResponse({ error: 'URL này đã tồn tại trong danh sách giám sát.' }, 409);
      }

      const nextName =
        (body?.name || '').trim() || parsedUrl.hostname + parsedUrl.pathname.replace(/\/$/, '');
      monitor.name = nextName.slice(0, 80);
      monitor.url = normalizedUrl;

      await saveState(storage, state);
      return jsonResponse({
        message: 'Đã cập nhật thông tin URL.',
        monitor,
        data: buildDashboardPayload(state, ctx),
      });
    }

    // DELETE /api/monitors/:id - Delete a monitor
    if (method === 'DELETE' && pathname.startsWith('/api/monitors/')) {
      const id = decodeURIComponent(pathname.replace('/api/monitors/', '')).trim();
      const state = await loadState(storage);
      const beforeLen = state.monitors.length;
      state.monitors = state.monitors.filter((m) => m.id !== id);

      if (state.monitors.length === beforeLen) {
        return jsonResponse({ error: 'Không tìm thấy monitor cần xóa.' }, 404);
      }

      await saveState(storage, state);
      return jsonResponse({
        message: 'Đã xóa URL khỏi danh sách giám sát.',
        data: buildDashboardPayload(state, ctx),
      });
    }

    // POST /api/check or POST /api/check/:id - Manual check now
    if (method === 'POST' && (pathname === '/api/check' || pathname.startsWith('/api/check/'))) {
      const targetId =
        pathname.startsWith('/api/check/') && pathname.length > '/api/check/'.length
          ? decodeURIComponent(pathname.replace('/api/check/', '')).trim()
          : null;

      const { notFound, state } = await runMonitorChecks(ctx, targetId, false);
      if (notFound) {
        return jsonResponse({ error: 'Không tìm thấy monitor để kiểm tra.' }, 404);
      }

      return jsonResponse({
        message: targetId ? 'Đã kiểm tra xong URL.' : 'Đã kiểm tra xong toàn bộ danh sách.',
        data: buildDashboardPayload(state, ctx),
      });
    }

    // POST /api/test-telegram - Send a test alert to verify Telegram setup
    if (method === 'POST' && pathname === '/api/test-telegram') {
      const res = await sendTelegramMessage(
        config,
        `🔔 <b>[LaziView] Kiểm tra kết nối Telegram thành công!</b>\n🖥️ <b>Nền tảng:</b> ${escapeHtml(
          config.platform || 'Unknown'
        )}\n🕒 ${formatTimeVN(new Date().toISOString())} (UTC+7)`
      );
      if (!res.sent) {
        return jsonResponse({ error: res.reason }, 400);
      }
      return jsonResponse({ message: 'Đã gửi tin nhắn kiểm tra tới Telegram!' });
    }

    return jsonResponse({ error: 'Endpoint không tồn tại.' }, 404);
  } catch (err) {
    console.error('Unhandled error:', err);
    return jsonResponse(
      { error: err?.message || 'Lỗi nội bộ máy chủ (Internal Server Error).' },
      500
    );
  }
}

// ============================================================================
// Frontend Dashboard HTML / CSS / JS
// ============================================================================

export function renderDashboardHTML() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LaziView — Website Uptime Monitor</title>
  <style>
    :root {
      --bg-main: #0c2333;
      --bg-card: #132d42;
      --bg-card-hover: #17364f;
      --bg-input: #0a1c29;
      --border: rgba(145, 187, 229, 0.14);
      --border-strong: rgba(145, 187, 229, 0.28);
      --accent: #3376BC;
      --accent-hover: #3d87d4;
      --text-primary: #f0f6fc;
      --text-secondary: #91bbe5;
      --text-muted: rgba(145, 187, 229, 0.58);
      --up: #10b981;
      --up-bg: rgba(16, 185, 129, 0.14);
      --cf: #F4a82c;
      --cf-bg: rgba(244, 168, 44, 0.14);
      --down: #C14d7c;
      --down-bg: rgba(193, 77, 124, 0.16);
      --empty-bar: rgba(145, 187, 229, 0.12);
      --radius: 14px;
      --radius-sm: 10px;
      --shadow: 0 10px 30px rgba(0, 0, 0, 0.28);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background-color: var(--bg-main);
      background-image:
        radial-gradient(circle at 12% 0%, rgba(51, 118, 188, 0.18), transparent 42%),
        radial-gradient(circle at 88% 12%, rgba(16, 185, 129, 0.08), transparent 36%);
      color: var(--text-primary);
      min-height: 100vh;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    .container {
      max-width: 1160px;
      margin: 0 auto;
      padding: 24px 20px 56px;
    }

    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 22px;
    }

    .brand { display: flex; align-items: center; gap: 12px; }

    .brand-logo {
      width: 42px;
      height: 42px;
      border-radius: 12px;
      background: linear-gradient(135deg, var(--accent), #1e4f85);
      display: grid;
      place-items: center;
      box-shadow: 0 6px 18px rgba(51, 118, 188, 0.35);
      border: 1px solid rgba(255, 255, 255, 0.12);
    }

    .brand-title { font-size: 1.35rem; font-weight: 700; letter-spacing: -0.02em; }
    .brand-sub { font-size: 0.82rem; color: var(--text-secondary); }

    .topbar-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 9px 16px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: var(--bg-card);
      color: var(--text-primary);
      font-size: 0.88rem;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.18s ease;
      text-decoration: none;
    }

    .btn:hover:not(:disabled) {
      background: var(--bg-card-hover);
      border-color: var(--border-strong);
      transform: translateY(-1px);
    }

    .btn:disabled { opacity: 0.55; cursor: not-allowed; transform: none; }
    .btn-primary { background: var(--accent); border-color: rgba(255, 255, 255, 0.12); color: #fff; }
    .btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
    .btn-danger { background: var(--down-bg); border-color: rgba(193, 77, 124, 0.35); color: #f39bbd; }
    .btn-danger:hover:not(:disabled) { background: rgba(193, 77, 124, 0.28); color: #fff; }
    .btn-sm { padding: 6px 11px; font-size: 0.8rem; border-radius: 8px; }

    .status-banner {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px 24px;
      margin-bottom: 24px;
      box-shadow: var(--shadow);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
      flex-wrap: wrap;
      position: relative;
      overflow: hidden;
    }

    .status-banner::before {
      content: "";
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 5px;
      background: var(--accent);
    }

    .status-banner.operational::before { background: var(--up); }
    .status-banner.shielded::before { background: var(--cf); }
    .status-banner.degraded::before { background: var(--down); }

    .banner-left { display: flex; align-items: center; gap: 16px; }

    .pulse-dot { width: 14px; height: 14px; border-radius: 50%; flex-shrink: 0; position: relative; }
    .pulse-dot.up { background: var(--up); animation: pulse-up 2s infinite; }
    .pulse-dot.cf { background: var(--cf); animation: pulse-cf 2s infinite; }
    .pulse-dot.down { background: var(--down); animation: pulse-down 1.4s infinite; }
    .pulse-dot.unknown { background: var(--text-muted); }

    @keyframes pulse-up {
      0% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.55); }
      70% { box-shadow: 0 0 0 10px rgba(16, 185, 129, 0); }
      100% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0); }
    }
    @keyframes pulse-cf {
      0% { box-shadow: 0 0 0 0 rgba(244, 168, 44, 0.55); }
      70% { box-shadow: 0 0 0 10px rgba(244, 168, 44, 0); }
      100% { box-shadow: 0 0 0 0 rgba(244, 168, 44, 0); }
    }
    @keyframes pulse-down {
      0% { box-shadow: 0 0 0 0 rgba(193, 77, 124, 0.65); }
      70% { box-shadow: 0 0 0 10px rgba(193, 77, 124, 0); }
      100% { box-shadow: 0 0 0 0 rgba(193, 77, 124, 0); }
    }

    .banner-title { font-size: 1.15rem; font-weight: 700; }
    .banner-meta { font-size: 0.83rem; color: var(--text-secondary); margin-top: 2px; }
    .banner-stats { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }

    .stat-pill {
      background: var(--bg-input);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 8px 14px;
      min-width: 92px;
      text-align: center;
    }

    .stat-pill-value { font-size: 1.15rem; font-weight: 700; line-height: 1.2; }
    .stat-pill-label {
      font-size: 0.72rem;
      color: var(--text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      margin-top: 2px;
    }

    .section-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin: 26px 0 14px;
      flex-wrap: wrap;
    }

    .section-title { font-size: 1.02rem; font-weight: 700; display: flex; align-items: center; gap: 8px; }
    .section-sub { font-size: 0.82rem; color: var(--text-secondary); }

    .monitors-grid { display: flex; flex-direction: column; gap: 14px; }

    .monitor-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 18px 20px;
      transition: border-color 0.2s ease;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
    }

    .monitor-card:hover { border-color: var(--border-strong); }
    .monitor-card.selected {
      border-color: var(--accent);
      box-shadow: 0 0 0 1px rgba(51, 118, 188, 0.45), 0 8px 24px rgba(0, 0, 0, 0.24);
    }

    .monitor-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 14px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }

    .monitor-info { display: flex; align-items: flex-start; gap: 12px; min-width: 220px; flex: 1; }
    .monitor-name { font-size: 1rem; font-weight: 700; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .monitor-url { display: inline-block; font-size: 0.82rem; color: var(--text-secondary); text-decoration: none; word-break: break-all; margin-top: 2px; }
    .monitor-url:hover { color: var(--text-primary); text-decoration: underline; }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.03em;
      text-transform: uppercase;
    }

    .badge-up { background: var(--up-bg); color: var(--up); border: 1px solid rgba(16, 185, 129, 0.3); }
    .badge-cf { background: var(--cf-bg); color: var(--cf); border: 1px solid rgba(244, 168, 44, 0.35); }
    .badge-down { background: var(--down-bg); color: #f288b0; border: 1px solid rgba(193, 77, 124, 0.4); }
    .badge-unknown { background: rgba(145, 187, 229, 0.12); color: var(--text-secondary); border: 1px solid var(--border); }

    .monitor-metrics { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
    .metric-item { text-align: right; }
    .metric-value { font-size: 0.94rem; font-weight: 700; font-variant-numeric: tabular-nums; }
    .metric-label { font-size: 0.72rem; color: var(--text-muted); }
    .card-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

    .history-bars {
      display: grid;
      grid-template-columns: repeat(90, minmax(0, 1fr));
      gap: 2.5px;
      height: 34px;
      align-items: end;
      margin-bottom: 8px;
    }

    .bar {
      height: 100%;
      border-radius: 3px;
      background: var(--empty-bar);
      transition: transform 0.12s ease, opacity 0.12s ease;
      cursor: pointer;
    }

    .bar.up { background: var(--up); }
    .bar.cf { background: var(--cf); }
    .bar.down { background: var(--down); }
    .bar.empty { cursor: default; opacity: 0.6; }
    .bar:not(.empty):hover { transform: scaleY(1.16); filter: brightness(1.15); }

    .history-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 0.74rem;
      color: var(--text-muted);
    }

    #barTooltip {
      position: fixed;
      z-index: 9999;
      pointer-events: none;
      background: #081824;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 0.78rem;
      color: var(--text-primary);
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
      min-width: 195px;
      display: none;
    }

    .tt-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 5px; font-weight: 700; }
    .tt-row { display: flex; justify-content: space-between; gap: 12px; color: var(--text-secondary); margin-top: 2px; }
    .tt-row strong { color: var(--text-primary); font-variant-numeric: tabular-nums; }

    .panels-grid { display: grid; grid-template-columns: 1.35fr 1fr; gap: 18px; margin-top: 24px; }
    @media (max-width: 900px) { .panels-grid { grid-template-columns: 1fr; } }

    .panel {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
      display: flex;
      flex-direction: column;
    }

    .panel-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }

    .select-input {
      background: var(--bg-input);
      color: var(--text-primary);
      border: 1px solid var(--border-strong);
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 0.82rem;
      outline: none;
      max-width: 240px;
    }
    .select-input:focus { border-color: var(--accent); }

    .chart-stats { display: flex; gap: 14px; flex-wrap: wrap; margin-bottom: 12px; font-size: 0.8rem; color: var(--text-secondary); }
    .chart-stats span strong { color: var(--text-primary); font-variant-numeric: tabular-nums; }

    .chart-wrap {
      position: relative;
      width: 100%;
      height: 230px;
      background: var(--bg-input);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
    }

    canvas#latencyChart { width: 100%; height: 100%; display: block; }

    .incident-list { display: flex; flex-direction: column; gap: 10px; max-height: 280px; overflow-y: auto; padding-right: 4px; }
    .incident-list::-webkit-scrollbar { width: 6px; }
    .incident-list::-webkit-scrollbar-thumb { background: rgba(145, 187, 229, 0.22); border-radius: 99px; }

    .incident-item {
      background: var(--bg-input);
      border: 1px solid var(--border);
      border-left: 3px solid var(--down);
      border-radius: 10px;
      padding: 11px 13px;
      font-size: 0.82rem;
    }
    .incident-item.recovered { border-left-color: var(--up); }
    .incident-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
    .incident-name { font-weight: 700; }
    .incident-time { font-size: 0.74rem; color: var(--text-muted); white-space: nowrap; }
    .incident-detail { color: var(--text-secondary); font-size: 0.79rem; }

    .empty-state { text-align: center; padding: 36px 16px; color: var(--text-secondary); font-size: 0.88rem; }

    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(5, 14, 22, 0.72);
      backdrop-filter: blur(4px);
      display: none;
      align-items: center;
      justify-content: center;
      z-index: 1000;
      padding: 16px;
    }
    .modal-backdrop.open { display: flex; }

    .modal {
      background: var(--bg-card);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius);
      width: 100%;
      max-width: 440px;
      padding: 22px 24px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
    }

    .modal-title { font-size: 1.08rem; font-weight: 700; margin-bottom: 6px; }
    .modal-desc { font-size: 0.83rem; color: var(--text-secondary); margin-bottom: 16px; }
    .form-group { margin-bottom: 14px; }
    .form-label { display: block; font-size: 0.82rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 6px; }

    .form-input {
      width: 100%;
      padding: 10px 12px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-strong);
      background: var(--bg-input);
      color: var(--text-primary);
      font-size: 0.9rem;
      outline: none;
    }
    .form-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(51, 118, 188, 0.25); }
    .modal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }

    .toast-container { position: fixed; bottom: 20px; right: 20px; z-index: 2000; display: flex; flex-direction: column; gap: 8px; }
    .toast {
      background: #0a1d2b;
      border: 1px solid var(--border-strong);
      border-left: 4px solid var(--accent);
      color: var(--text-primary);
      padding: 11px 16px;
      border-radius: 10px;
      font-size: 0.84rem;
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.45);
      max-width: 340px;
      animation: slideIn 0.2s ease;
    }
    .toast.success { border-left-color: var(--up); }
    .toast.error { border-left-color: var(--down); }

    @keyframes slideIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }

    .legend { display: flex; align-items: center; gap: 14px; font-size: 0.78rem; color: var(--text-secondary); flex-wrap: wrap; }
    .legend-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 5px; }
    .spin { animation: spin 0.9s linear infinite; }
    @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

    @media (max-width: 640px) {
      .history-bars { gap: 1.5px; height: 28px; }
      .metric-item { text-align: left; }
      .status-banner { padding: 16px; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="topbar">
      <div class="brand">
        <div class="brand-logo" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline>
          </svg>
        </div>
        <div>
          <div class="brand-title">LaziView</div>
          <div class="brand-sub" id="brandSub">Website Uptime Monitor</div>
        </div>
      </div>

      <div class="topbar-actions">
        <button class="btn" id="btnAdminAuth" style="display:none;" title="Đăng nhập quản trị">
          🔒 Quản trị
        </button>
        <button class="btn" id="btnTestTelegram" title="Gửi tin nhắn kiểm tra Telegram">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="22" y1="2" x2="11" y2="13"></line>
            <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
          </svg>
          Test Telegram
        </button>
        <button class="btn" id="btnCheckAll">
          <svg id="checkAllIcon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="23 4 23 10 17 10"></polyline>
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
          </svg>
          Kiểm tra ngay
        </button>
        <button class="btn btn-primary" id="btnOpenAdd">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
          Thêm URL
        </button>
      </div>
    </header>

    <section class="status-banner" id="statusBanner">
      <div class="banner-left">
        <div class="pulse-dot unknown" id="bannerDot"></div>
        <div>
          <div class="banner-title" id="bannerTitle">Đang tải dữ liệu giám sát...</div>
          <div class="banner-meta" id="bannerMeta">Tự động kiểm tra định kỳ qua Cron</div>
        </div>
      </div>
      <div class="banner-stats">
        <div class="stat-pill">
          <div class="stat-pill-value" style="color: var(--up)" id="statUp">-</div>
          <div class="stat-pill-label">UP</div>
        </div>
        <div class="stat-pill">
          <div class="stat-pill-value" style="color: var(--cf)" id="statCf">-</div>
          <div class="stat-pill-label">CF Shield</div>
        </div>
        <div class="stat-pill">
          <div class="stat-pill-value" style="color: var(--down)" id="statDown">-</div>
          <div class="stat-pill-label">DOWN</div>
        </div>
      </div>
    </section>

    <div class="section-header">
      <div class="section-title">
        Danh sách Monitor
        <span class="section-sub" id="monitorCountLabel"></span>
      </div>
      <div class="legend">
        <span><span class="legend-dot" style="background: var(--up)"></span>UP (200-299)</span>
        <span><span class="legend-dot" style="background: var(--cf)"></span>CF_SHIELDED (CF WAF)</span>
        <span><span class="legend-dot" style="background: var(--down)"></span>DOWN (5xx/Lỗi)</span>
      </div>
    </div>

    <div class="monitors-grid" id="monitorsGrid">
      <div class="panel empty-state">Đang tải danh sách URL...</div>
    </div>

    <div class="panels-grid">
      <section class="panel">
        <div class="panel-header">
          <div class="section-title">Biểu đồ thời gian phản hồi (ms)</div>
          <select id="chartMonitorSelect" class="select-input" aria-label="Chọn monitor hiển thị biểu đồ"></select>
        </div>
        <div class="chart-stats" id="chartStats">
          <span>Min: <strong>—</strong></span>
          <span>Trung bình: <strong>—</strong></span>
          <span>Max: <strong>—</strong></span>
          <span>Số mẫu: <strong>0</strong></span>
        </div>
        <div class="chart-wrap">
          <canvas id="latencyChart"></canvas>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <div class="section-title">Nhật ký sự cố</div>
          <span class="section-sub" id="incidentCount">0 bản ghi</span>
        </div>
        <div class="incident-list" id="incidentList">
          <div class="empty-state">Chưa ghi nhận sự cố nào.</div>
        </div>
      </section>
    </div>
  </div>

  <div id="barTooltip"></div>

  <!-- Add / Edit URL Modal -->
  <div class="modal-backdrop" id="monitorModal">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="monitorModalTitle">
      <div class="modal-title" id="monitorModalTitle">Thêm URL giám sát mới</div>
      <div class="modal-desc" id="monitorModalDesc">Hệ thống sẽ kiểm tra ngay lập tức và lưu trạng thái.</div>
      <form id="monitorForm">
        <div class="form-group">
          <label class="form-label" for="inputName">Tên hiển thị (tùy chọn)</label>
          <input class="form-input" id="inputName" type="text" placeholder="VD: Trang chủ Lazi" maxlength="80" />
        </div>
        <div class="form-group">
          <label class="form-label" for="inputUrl">Địa chỉ URL *</label>
          <input class="form-input" id="inputUrl" type="url" placeholder="https://example.com" required />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn" id="btnCancelMonitor">Hủy</button>
          <button type="submit" class="btn btn-primary" id="btnSubmitMonitor">Thêm & Kiểm tra</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Delete Confirm Modal -->
  <div class="modal-backdrop" id="deleteModal">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="deleteModalTitle">
      <div class="modal-title" id="deleteModalTitle">Xác nhận xóa URL</div>
      <div class="modal-desc" id="deleteModalDesc">Bạn có chắc muốn xóa URL này khỏi danh sách giám sát?</div>
      <div class="modal-actions">
        <button type="button" class="btn" id="btnCancelDelete">Hủy</button>
        <button type="button" class="btn btn-danger" id="btnConfirmDelete">Xóa ngay</button>
      </div>
    </div>
  </div>

  <!-- Admin Password Modal -->
  <div class="modal-backdrop" id="authModal">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="authModalTitle">
      <div class="modal-title" id="authModalTitle">Xác thực quản trị</div>
      <div class="modal-desc">Nhập ADMIN_PASSWORD để mở khóa các thao tác thêm/sửa/xóa và kiểm tra thủ công.</div>
      <form id="authForm">
        <div class="form-group">
          <label class="form-label" for="inputAdminPass">Mật khẩu quản trị</label>
          <input class="form-input" id="inputAdminPass" type="password" placeholder="Nhập mật khẩu..." required />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn" id="btnCancelAuth">Đóng</button>
          <button type="submit" class="btn btn-primary" id="btnSubmitAuth">Xác nhận</button>
        </div>
      </form>
    </div>
  </div>

  <div class="toast-container" id="toastContainer"></div>

  <script>
    const state = {
      data: null,
      selectedMonitorId: null,
      editingMonitorId: null,
      pendingDeleteId: null,
      isChecking: false,
      adminPassword: sessionStorage.getItem('laziview_admin_pass') || '',
    };

    const $ = (id) => document.getElementById(id);

    function showToast(message, type = 'info') {
      const el = document.createElement('div');
      el.className = 'toast ' + type;
      el.textContent = message;
      $('toastContainer').appendChild(el);
      setTimeout(() => el.remove(), 4000);
    }

    function escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function formatTime(iso) {
      if (!iso) return 'Chưa kiểm tra';
      try {
        return new Intl.DateTimeFormat('vi-VN', {
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        }).format(new Date(iso));
      } catch {
        return iso;
      }
    }

    function formatDuration(ms) {
      if (!ms || ms < 0) return '';
      const sec = Math.floor(ms / 1000);
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      const out = [];
      if (h) out.push(h + 'g');
      if (m) out.push(m + 'p');
      if (s || !out.length) out.push(s + 's');
      return out.join(' ');
    }

    function statusMeta(status) {
      switch (status) {
        case 'UP':
          return { label: 'UP', badge: 'badge-up', dot: 'up', bar: 'up', color: '#10b981' };
        case 'CF_SHIELDED':
          return { label: 'CF_SHIELDED', badge: 'badge-cf', dot: 'cf', bar: 'cf', color: '#F4a82c' };
        case 'DOWN':
          return { label: 'DOWN', badge: 'badge-down', dot: 'down', bar: 'down', color: '#C14d7c' };
        default:
          return { label: 'PENDING', badge: 'badge-unknown', dot: 'unknown', bar: 'empty', color: '#91bbe5' };
      }
    }

    async function apiFetch(url, options = {}) {
      const headers = new Headers(options.headers || {});
      if (state.adminPassword) {
        headers.set('X-Admin-Password', state.adminPassword);
      }
      const res = await fetch(url, { ...options, headers });
      const json = await res.json().catch(() => ({}));
      if (res.status === 401 && json.authRequired) {
        $('authModal').classList.add('open');
        setTimeout(() => $('inputAdminPass').focus(), 50);
      }
      if (!res.ok) {
        throw new Error(json.error || 'Yêu cầu thất bại');
      }
      return json;
    }

    async function fetchDashboard() {
      try {
        const res = await fetch('/api/monitors', { cache: 'no-store' });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Không thể tải dữ liệu');
        state.data = json;
        if (
          !state.selectedMonitorId ||
          !json.monitors.some((m) => m.id === state.selectedMonitorId)
        ) {
          state.selectedMonitorId = json.monitors[0]?.id || null;
        }
        renderAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
    }

    function renderAll() {
      const data = state.data;
      if (!data) return;
      renderBanner(data);
      renderMonitors(data.monitors);
      renderChartSelect(data.monitors);
      renderLatencyChart();
      renderIncidents(data.incidents);
    }

    function renderBanner(data) {
      const banner = $('statusBanner');
      const dot = $('bannerDot');
      const title = $('bannerTitle');
      const meta = $('bannerMeta');
      const authBtn = $('btnAdminAuth');

      $('brandSub').textContent = \`Uptime Monitor • \${data.platform || 'Cloud'} • \${data.storage?.label || 'Storage'}\`;

      if (data.authRequired) {
        authBtn.style.display = 'inline-flex';
        authBtn.textContent = state.adminPassword ? '🔓 Đã mở khóa' : '🔒 Quản trị';
      } else {
        authBtn.style.display = 'none';
      }

      banner.className = 'status-banner';
      dot.className = 'pulse-dot';

      if (data.overallStatus === 'DEGRADED') {
        banner.classList.add('degraded');
        dot.classList.add('down');
        title.textContent = \`Phát hiện \${data.counts.down} dịch vụ đang gặp sự cố (DOWN)\`;
      } else if (data.overallStatus === 'SHIELDED') {
        banner.classList.add('shielded');
        dot.classList.add('cf');
        title.textContent = 'Hệ thống ổn định — Một số URL đang bật khiên Cloudflare';
      } else if (data.overallStatus === 'OPERATIONAL') {
        banner.classList.add('operational');
        dot.classList.add('up');
        title.textContent = 'Tất cả hệ thống đang hoạt động bình thường';
      } else {
        dot.classList.add('unknown');
        title.textContent = 'Sẵn sàng giám sát — Bấm "Kiểm tra ngay" để bắt đầu';
      }

      const cronText = data.lastCronRun
        ? \`Cron gần nhất: \${formatTime(data.lastCronRun)}\`
        : 'Cron chạy tự động định kỳ';
      const tgText = data.telegramConfigured ? 'Telegram: Đã kết nối' : 'Telegram: Chưa cấu hình';
      meta.textContent = \`\${cronText}  •  \${tgText}  •  Cập nhật: \${formatTime(data.serverTime)}\`;

      $('statUp').textContent = data.counts.up;
      $('statCf').textContent = data.counts.cfShielded;
      $('statDown').textContent = data.counts.down;
      $('monitorCountLabel').textContent = \`(\${data.counts.total} URL)\`;
    }

    function renderMonitors(monitors) {
      const grid = $('monitorsGrid');
      if (!monitors.length) {
        grid.innerHTML = '<div class="panel empty-state">Chưa có URL nào được giám sát. Hãy bấm "Thêm URL" để bắt đầu.</div>';
        return;
      }

      grid.innerHTML = monitors
        .map((m) => {
          const meta = statusMeta(m.status);
          const history = Array.isArray(m.history) ? m.history : [];
          const padded = Array(Math.max(0, 90 - history.length)).fill(null).concat(history.slice(-90));

          const barsHtml = padded
            .map((item, idx) => {
              if (!item) return '<div class="bar empty"></div>';
              const bMeta = statusMeta(item.status);
              return \`<div class="bar \${bMeta.bar}" data-mid="\${escapeHtml(m.id)}" data-idx="\${idx - (90 - Math.min(90, history.length))}"></div>\`;
            })
            .join('');

          const uptimeStr = m.uptimePercent !== null ? \`\${m.uptimePercent}%\` : '—';
          const latencyStr = m.lastResponseTime !== null ? \`\${m.lastResponseTime} ms\` : '—';
          const codeStr = m.lastStatusCode !== null ? (m.lastStatusCode === 0 ? 'ERR' : \`HTTP \${m.lastStatusCode}\`) : '—';
          const selectedClass = m.id === state.selectedMonitorId ? 'selected' : '';

          return \`
            <article class="monitor-card \${selectedClass}" data-card-id="\${escapeHtml(m.id)}">
              <div class="monitor-top">
                <div class="monitor-info">
                  <div class="pulse-dot \${meta.dot}" style="margin-top: 6px;"></div>
                  <div>
                    <div class="monitor-name">
                      <span>\${escapeHtml(m.name)}</span>
                      <span class="badge \${meta.badge}">\${meta.label}</span>
                    </div>
                    <a class="monitor-url" href="\${escapeHtml(m.url)}" target="_blank" rel="noopener noreferrer">\${escapeHtml(m.url)}</a>
                  </div>
                </div>

                <div class="monitor-metrics">
                  <div class="metric-item">
                    <div class="metric-value">\${uptimeStr}</div>
                    <div class="metric-label">Uptime (90 lần)</div>
                  </div>
                  <div class="metric-item">
                    <div class="metric-value">\${latencyStr}</div>
                    <div class="metric-label">\${codeStr}</div>
                  </div>
                  <div class="card-actions">
                    <button class="btn btn-sm" data-action="chart" data-id="\${escapeHtml(m.id)}" title="Xem biểu đồ độ trễ">Biểu đồ</button>
                    <button class="btn btn-sm" data-action="check" data-id="\${escapeHtml(m.id)}" title="Kiểm tra URL này">Kiểm tra</button>
                    <button class="btn btn-sm" data-action="edit" data-id="\${escapeHtml(m.id)}" title="Sửa tên/URL">Sửa</button>
                    <button class="btn btn-sm btn-danger" data-action="delete" data-id="\${escapeHtml(m.id)}" title="Xóa URL">Xóa</button>
                  </div>
                </div>
              </div>

              <div class="history-bars">\${barsHtml}</div>
              <div class="history-footer">
                <span>90 lần kiểm tra gần nhất</span>
                <span>Kiểm tra cuối: \${formatTime(m.lastCheckedAt)}</span>
              </div>
            </article>
          \`;
        })
        .join('');
    }

    function renderChartSelect(monitors) {
      const sel = $('chartMonitorSelect');
      sel.innerHTML = monitors
        .map(
          (m) =>
            \`<option value="\${escapeHtml(m.id)}" \${
              m.id === state.selectedMonitorId ? 'selected' : ''
            }>\${escapeHtml(m.name)}</option>\`
        )
        .join('');
    }

    function renderLatencyChart() {
      const canvas = $('latencyChart');
      const ctx = canvas.getContext('2d');
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(300, Math.floor(rect.width * dpr));
      canvas.height = Math.max(180, Math.floor(rect.height * dpr));
      ctx.scale(dpr, dpr);

      const width = rect.width;
      const height = rect.height;
      ctx.clearRect(0, 0, width, height);

      const monitor = state.data?.monitors?.find((m) => m.id === state.selectedMonitorId);
      const history = monitor?.history || [];

      if (!history.length) {
        $('chartStats').innerHTML =
          '<span>Min: <strong>—</strong></span><span>Trung bình: <strong>—</strong></span><span>Max: <strong>—</strong></span><span>Số mẫu: <strong>0</strong></span>';
        ctx.fillStyle = 'rgba(145, 187, 229, 0.55)';
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Chưa có dữ liệu lịch sử để vẽ biểu đồ', width / 2, height / 2);
        return;
      }

      const values = history.map((h) => h.responseTime || 0);
      const minVal = Math.min(...values);
      const maxVal = Math.max(...values, 10);
      const avgVal = Math.round(values.reduce((a, b) => a + b, 0) / values.length);

      $('chartStats').innerHTML = \`
        <span>Min: <strong>\${minVal} ms</strong></span>
        <span>Trung bình: <strong>\${avgVal} ms</strong></span>
        <span>Max: <strong>\${maxVal} ms</strong></span>
        <span>Số mẫu: <strong>\${values.length}</strong></span>
      \`;

      const pad = { top: 20, right: 16, bottom: 26, left: 48 };
      const plotW = width - pad.left - pad.right;
      const plotH = height - pad.top - pad.bottom;
      const yMax = Math.ceil((maxVal * 1.15) / 50) * 50 || 100;

      ctx.strokeStyle = 'rgba(145, 187, 229, 0.12)';
      ctx.lineWidth = 1;
      ctx.font = '11px sans-serif';
      ctx.fillStyle = 'rgba(145, 187, 229, 0.65)';
      ctx.textAlign = 'right';

      const steps = 4;
      for (let i = 0; i <= steps; i++) {
        const y = pad.top + (plotH * i) / steps;
        const labelVal = Math.round(yMax - (yMax * i) / steps);
        ctx.beginPath();
        ctx.moveTo(pad.left, y);
        ctx.lineTo(width - pad.right, y);
        ctx.stroke();
        ctx.fillText(labelVal + 'ms', pad.left - 6, y + 4);
      }

      const points = history.map((h, i) => {
        const x =
          history.length === 1
            ? pad.left + plotW / 2
            : pad.left + (plotW * i) / (history.length - 1);
        const y = pad.top + plotH - ((h.responseTime || 0) / yMax) * plotH;
        return { x, y, item: h };
      });

      const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      grad.addColorStop(0, 'rgba(51, 118, 188, 0.42)');
      grad.addColorStop(1, 'rgba(51, 118, 188, 0.02)');

      ctx.beginPath();
      ctx.moveTo(points[0].x, pad.top + plotH);
      points.forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.lineTo(points[points.length - 1].x, pad.top + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      points.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.strokeStyle = '#3376BC';
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.stroke();

      points.forEach((p) => {
        const m = statusMeta(p.item.status);
        ctx.beginPath();
        ctx.arc(p.x, p.y, history.length > 40 ? 2.2 : 3.4, 0, Math.PI * 2);
        ctx.fillStyle = m.color;
        ctx.fill();
      });

      ctx.fillStyle = 'rgba(145, 187, 229, 0.6)';
      ctx.textAlign = 'left';
      ctx.fillText(formatTime(history[0].checkedAt), pad.left, height - 6);
      ctx.textAlign = 'right';
      ctx.fillText(formatTime(history[history.length - 1].checkedAt), width - pad.right, height - 6);
    }

    function renderIncidents(incidents) {
      const list = $('incidentList');
      $('incidentCount').textContent = \`\${incidents.length} bản ghi\`;

      if (!incidents.length) {
        list.innerHTML = '<div class="empty-state">Chưa ghi nhận sự cố nào. Hệ thống đang hoạt động ổn định.</div>';
        return;
      }

      list.innerHTML = incidents
        .map((inc) => {
          const isRec = inc.type === 'RECOVERED';
          const badge = isRec
            ? '<span class="badge badge-up">KHÔI PHỤC</span>'
            : '<span class="badge badge-down">SỰ CỐ DOWN</span>';
          const dur = isRec && inc.durationMs ? \` • Gián đoạn \${formatDuration(inc.durationMs)}\` : '';
          const errText = inc.error ? \` • \${escapeHtml(inc.error)}\` : '';
          return \`
            <div class="incident-item \${isRec ? 'recovered' : ''}">
              <div class="incident-top">
                <span class="incident-name">\${escapeHtml(inc.monitorName)}</span>
                \${badge}
              </div>
              <div class="incident-detail">
                <code>\${escapeHtml(inc.fromStatus)} → \${escapeHtml(inc.toStatus)}</code>
                (HTTP \${inc.statusCode || 'ERR'}, \${inc.responseTime} ms)\${errText}\${dur}
              </div>
              <div class="incident-time" style="margin-top: 4px;">\${formatTime(inc.timestamp)}</div>
            </div>
          \`;
        })
        .join('');
    }

    // Tooltip
    const tooltip = $('barTooltip');
    $('monitorsGrid').addEventListener('mousemove', (e) => {
      const bar = e.target.closest('.bar:not(.empty)');
      if (!bar) { tooltip.style.display = 'none'; return; }
      const monitor = state.data?.monitors?.find((m) => m.id === bar.dataset.mid);
      const item = monitor?.history?.[Number(bar.dataset.idx)];
      if (!item) { tooltip.style.display = 'none'; return; }

      const meta = statusMeta(item.status);
      tooltip.innerHTML = \`
        <div class="tt-header">
          <span style="color: \${meta.color}">● \${meta.label}</span>
          <span>HTTP \${item.statusCode || 'ERR'}</span>
        </div>
        <div class="tt-row"><span>Thời gian:</span><strong>\${formatTime(item.checkedAt)}</strong></div>
        <div class="tt-row"><span>Độ trễ:</span><strong>\${item.responseTime} ms</strong></div>
        \${item.error ? \`<div class="tt-row"><span>Ghi chú:</span><strong>\${escapeHtml(item.error)}</strong></div>\` : ''}
      \`;
      tooltip.style.display = 'block';

      const pad = 14;
      let left = e.clientX + pad;
      let top = e.clientY - tooltip.offsetHeight - pad;
      if (left + tooltip.offsetWidth > window.innerWidth - 10) left = e.clientX - tooltip.offsetWidth - pad;
      if (top < 10) top = e.clientY + pad;
      tooltip.style.left = left + 'px';
      tooltip.style.top = top + 'px';
    });

    $('monitorsGrid').addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

    // Card Actions (Chart / Check / Edit / Delete)
    $('monitorsGrid').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const id = btn.dataset.id;

      if (action === 'chart') {
        state.selectedMonitorId = id;
        renderAll();
        $('latencyChart').scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (action === 'check') {
        btn.disabled = true;
        btn.textContent = 'Đang kiểm tra...';
        try {
          const json = await apiFetch('/api/check/' + encodeURIComponent(id), { method: 'POST' });
          state.data = json.data;
          renderAll();
          showToast('Đã cập nhật trạng thái URL!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Kiểm tra';
        }
      } else if (action === 'edit') {
        const monitor = state.data?.monitors?.find((m) => m.id === id);
        if (!monitor) return;
        state.editingMonitorId = id;
        $('monitorModalTitle').textContent = 'Sửa thông tin URL';
        $('monitorModalDesc').textContent = 'Cập nhật tên hoặc địa chỉ URL mà không làm mất lịch sử kiểm tra.';
        $('btnSubmitMonitor').textContent = 'Lưu thay đổi';
        $('inputName').value = monitor.name || '';
        $('inputUrl').value = monitor.url || '';
        $('monitorModal').classList.add('open');
        setTimeout(() => $('inputName').focus(), 50);
      } else if (action === 'delete') {
        const monitor = state.data?.monitors?.find((m) => m.id === id);
        state.pendingDeleteId = id;
        $('deleteModalDesc').textContent = \`Bạn có chắc muốn xóa "\${monitor?.name || id}" (\${monitor?.url || ''}) khỏi danh sách giám sát?\`;
        $('deleteModal').classList.add('open');
      }
    });

    // Check All Now
    $('btnCheckAll').addEventListener('click', async () => {
      if (state.isChecking) return;
      state.isChecking = true;
      $('btnCheckAll').disabled = true;
      $('checkAllIcon').classList.add('spin');
      try {
        const json = await apiFetch('/api/check', { method: 'POST' });
        state.data = json.data;
        renderAll();
        showToast('Đã kiểm tra xong toàn bộ URL!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        state.isChecking = false;
        $('btnCheckAll').disabled = false;
        $('checkAllIcon').classList.remove('spin');
      }
    });

    // Test Telegram
    $('btnTestTelegram').addEventListener('click', async () => {
      const btn = $('btnTestTelegram');
      btn.disabled = true;
      try {
        const json = await apiFetch('/api/test-telegram', { method: 'POST' });
        showToast(json.message, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // Chart Select
    $('chartMonitorSelect').addEventListener('change', (e) => {
      state.selectedMonitorId = e.target.value;
      renderAll();
    });

    // Add / Edit Modal
    $('btnOpenAdd').addEventListener('click', () => {
      state.editingMonitorId = null;
      $('monitorForm').reset();
      $('monitorModalTitle').textContent = 'Thêm URL giám sát mới';
      $('monitorModalDesc').textContent = 'Hệ thống sẽ kiểm tra ngay lập tức và lưu trạng thái.';
      $('btnSubmitMonitor').textContent = 'Thêm & Kiểm tra';
      $('monitorModal').classList.add('open');
      setTimeout(() => $('inputUrl').focus(), 50);
    });
    $('btnCancelMonitor').addEventListener('click', () => $('monitorModal').classList.remove('open'));
    $('monitorModal').addEventListener('click', (e) => {
      if (e.target === $('monitorModal')) $('monitorModal').classList.remove('open');
    });

    $('monitorForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = $('btnSubmitMonitor');
      const isEdit = Boolean(state.editingMonitorId);
      submitBtn.disabled = true;
      submitBtn.textContent = isEdit ? 'Đang lưu...' : 'Đang thêm...';
      try {
        const endpoint = isEdit
          ? '/api/monitors/' + encodeURIComponent(state.editingMonitorId)
          : '/api/monitors';
        const json = await apiFetch(endpoint, {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: $('inputName').value.trim(),
            url: $('inputUrl').value.trim(),
          }),
        });
        state.data = json.data;
        if (!isEdit && json.monitor?.id) {
          state.selectedMonitorId = json.monitor.id;
        }
        $('monitorModal').classList.remove('open');
        renderAll();
        showToast(
          isEdit ? 'Đã cập nhật thông tin URL!' : 'Đã thêm URL và hoàn tất kiểm tra lần đầu!',
          'success'
        );
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Lưu thay đổi' : 'Thêm & Kiểm tra';
      }
    });

    // Delete Modal
    $('btnCancelDelete').addEventListener('click', () => $('deleteModal').classList.remove('open'));
    $('deleteModal').addEventListener('click', (e) => {
      if (e.target === $('deleteModal')) $('deleteModal').classList.remove('open');
    });
    $('btnConfirmDelete').addEventListener('click', async () => {
      if (!state.pendingDeleteId) return;
      const btn = $('btnConfirmDelete');
      btn.disabled = true;
      try {
        const json = await apiFetch('/api/monitors/' + encodeURIComponent(state.pendingDeleteId), {
          method: 'DELETE',
        });
        state.data = json.data;
        if (state.selectedMonitorId === state.pendingDeleteId) {
          state.selectedMonitorId = state.data.monitors[0]?.id || null;
        }
        $('deleteModal').classList.remove('open');
        renderAll();
        showToast('Đã xóa URL khỏi danh sách giám sát.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
        state.pendingDeleteId = null;
      }
    });

    // Admin Auth Modal
    $('btnAdminAuth').addEventListener('click', () => {
      $('inputAdminPass').value = state.adminPassword;
      $('authModal').classList.add('open');
      setTimeout(() => $('inputAdminPass').focus(), 50);
    });
    $('btnCancelAuth').addEventListener('click', () => $('authModal').classList.remove('open'));
    $('authModal').addEventListener('click', (e) => {
      if (e.target === $('authModal')) $('authModal').classList.remove('open');
    });
    $('authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pass = $('inputAdminPass').value;
      const btn = $('btnSubmitAuth');
      btn.disabled = true;
      try {
        const res = await fetch('/api/auth/verify', {
          method: 'POST',
          headers: { 'X-Admin-Password': pass },
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Mật khẩu không đúng');
        state.adminPassword = pass;
        sessionStorage.setItem('laziview_admin_pass', pass);
        $('authModal').classList.remove('open');
        renderAll();
        showToast('Đã xác thực quản trị thành công!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    window.addEventListener('resize', () => renderLatencyChart());
    fetchDashboard();
    setInterval(fetchDashboard, 60000);
  </script>
</body>
</html>`;
}
