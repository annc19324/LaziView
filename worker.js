/**
 * LaziView - Cloudflare Workers Entrypoint (fetch + scheduled)
 */

import { handleRequest, runMonitorChecks } from './src/core.js';
import { createCloudflareKVStorage } from './src/storage.js';

function buildWorkerContext(env) {
  return {
    storage: createCloudflareKVStorage(env.LAZIVIEW_KV),
    config: {
      platform: 'Cloudflare Workers',
      telegramBotToken: env.TELEGRAM_BOT_TOKEN || '',
      telegramChatId: env.TELEGRAM_CHAT_ID || '',
      adminPassword: env.ADMIN_PASSWORD || '',
      cronSecret: env.CRON_SECRET || '',
    },
  };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runMonitorChecks(buildWorkerContext(env), null, true));
  },

  async fetch(request, env) {
    return handleRequest(request, buildWorkerContext(env));
  },
};
