import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRestKVStorage } from './storage.js';

/**
 * Local/Temp JSON File Storage Adapter (Node.js - Render / Local / Vercel fallback)
 */
export function createFileStorage(filePath, { persistent = true, label = 'Local JSON' } = {}) {
  let writeQueue = Promise.resolve();

  return {
    mode: persistent ? 'file' : 'tmp-file',
    label,
    persistent,
    async get() {
      try {
        const raw = await readFile(filePath, 'utf-8');
        return JSON.parse(raw);
      } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        throw err;
      }
    },
    async put(state) {
      const dir = path.dirname(filePath);
      const serialized = JSON.stringify(state, null, 2);
      writeQueue = writeQueue.then(async () => {
        await mkdir(dir, { recursive: true });
        await writeFile(filePath, serialized, 'utf-8');
      });
      return writeQueue;
    },
  };
}

/**
 * Auto-select the best storage backend for Node.js runtimes (Render, Vercel, Local):
 * 1. Vercel KV (KV_REST_API_URL + KV_REST_API_TOKEN)
 * 2. Upstash Redis (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
 * 3. JSON file (DATA_FILE env var, /tmp on Vercel, or ./data/state.json on Render/Local)
 */
export function createNodeStorage(env = process.env) {
  if (env.KV_REST_API_URL && env.KV_REST_API_TOKEN) {
    return createRestKVStorage(env.KV_REST_API_URL, env.KV_REST_API_TOKEN, 'Vercel KV');
  }

  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    return createRestKVStorage(
      env.UPSTASH_REDIS_REST_URL,
      env.UPSTASH_REDIS_REST_TOKEN,
      'Upstash Redis'
    );
  }

  const isVercel = Boolean(env.VERCEL);
  if (isVercel) {
    return createFileStorage('/tmp/laziview-state.json', {
      persistent: false,
      label: 'Tạm (/tmp - nên gắn Upstash/KV)',
    });
  }

  const dataFile = env.DATA_FILE || path.resolve(process.cwd(), 'data', 'state.json');
  return createFileStorage(dataFile, {
    persistent: true,
    label: env.DATA_FILE ? 'Persistent Disk' : 'Local JSON',
  });
}
