export const STATE_KEY = 'laziview:state:v1';

/**
 * Cloudflare KV Storage Adapter
 */
export function createCloudflareKVStorage(kvBinding) {
  return {
    mode: 'cloudflare-kv',
    label: 'Cloudflare KV',
    persistent: true,
    async get() {
      if (!kvBinding) {
        throw new Error('KV namespace binding "LAZIVIEW_KV" is not configured.');
      }
      return await kvBinding.get(STATE_KEY, { type: 'json' });
    },
    async put(state) {
      if (!kvBinding) {
        throw new Error('KV namespace binding "LAZIVIEW_KV" is not configured.');
      }
      await kvBinding.put(STATE_KEY, JSON.stringify(state));
    },
  };
}

/**
 * Upstash Redis / Vercel KV REST API Storage Adapter
 * Works with both Upstash Redis (UPSTASH_REDIS_REST_URL/TOKEN)
 * and Vercel KV (KV_REST_API_URL/TOKEN) with zero dependencies.
 */
export function createRestKVStorage(restUrl, restToken, label = 'Upstash / Vercel KV') {
  const baseUrl = restUrl.replace(/\/+$/, '');

  async function command(args) {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${restToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`KV REST API error (${res.status}): ${text}`);
    }

    const json = await res.json();
    if (json.error) {
      throw new Error(`KV REST API error: ${json.error}`);
    }
    return json.result;
  }

  return {
    mode: 'redis-kv',
    label,
    persistent: true,
    async get() {
      const raw = await command(['GET', STATE_KEY]);
      if (!raw) return null;
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    },
    async put(state) {
      await command(['SET', STATE_KEY, JSON.stringify(state)]);
    },
  };
}
