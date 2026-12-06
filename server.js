/**
 * LaziView - Standalone Node.js Server (Render / VPS / Local)
 * Includes built-in periodic Cron runner (default: every 5 minutes).
 */

import http from 'node:http';
import { runMonitorChecks } from './src/core.js';
import { buildNodeContext, nodeRequestHandler } from './src/node-http.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const CHECK_INTERVAL_MINUTES = Math.max(1, Number(process.env.CHECK_INTERVAL_MINUTES || 5));

const ctx = buildNodeContext(process.env);

const server = http.createServer((req, res) => {
  nodeRequestHandler(req, res, ctx).catch((err) => {
    console.error('Server error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Internal Server Error' }));
    }
  });
});

let isCronRunning = false;
async function triggerScheduledCheck() {
  if (isCronRunning) return;
  isCronRunning = true;
  try {
    const { state } = await runMonitorChecks(ctx, null, true);
    console.log(
      `[LaziView Cron] Checked ${state.monitors.length} URL(s) at ${state.lastCronRun}`
    );
  } catch (err) {
    console.error('[LaziView Cron] Check failed:', err);
  } finally {
    isCronRunning = false;
  }
}

server.listen(PORT, HOST, () => {
  console.log(
    `[LaziView] Listening on http://${HOST}:${PORT} (${ctx.config.platform} • ${ctx.storage.label})`
  );
  console.log(`[LaziView] Auto-check interval: every ${CHECK_INTERVAL_MINUTES} minute(s)`);

  // Run initial check shortly after boot unless disabled
  if (process.env.DISABLE_STARTUP_CHECK !== 'true') {
    setTimeout(triggerScheduledCheck, 3000);
  }
  setInterval(triggerScheduledCheck, CHECK_INTERVAL_MINUTES * 60 * 1000);
});
