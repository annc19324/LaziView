/**
 * Vercel Cron Job entrypoint (/api/cron)
 */

import { nodeRequestHandler } from '../src/node-http.js';

export default async function handler(req, res) {
  req.url = '/api/cron' + (req.url && req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
  return nodeRequestHandler(req, res);
}
