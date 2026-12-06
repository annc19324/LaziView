/**
 * Vercel Serverless Function entrypoint (Dashboard + REST API)
 */

import { nodeRequestHandler } from '../src/node-http.js';

export default async function handler(req, res) {
  return nodeRequestHandler(req, res);
}
