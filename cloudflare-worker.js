// Mikro Barkod — fiyat proxy'si (Cloudflare Workers, ücretsiz plan yeterli)
// Tarayıcı api.marketfiyati.org.tr'ye doğrudan bağlanamıyorsa (CORS) araya girer.
// Sadece marketfiyati API'sinin /api/v2/ yollarına, sadece POST ile izin verir.

const TARGET = 'https://api.marketfiyati.org.tr';
const ALLOWED_PATHS = ['search', 'searchByIdentity', 'searchSimilarProduct', 'nearest'];
// Kendi sitenin adresini yaz (sonunda / olmadan). Boş bırakırsan herkese açık olur.
const ALLOWED_ORIGIN = ''; // örn: 'https://KULLANICI.github.io'

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || '';
    const allow = ALLOWED_ORIGIN && origin !== ALLOWED_ORIGIN ? ALLOWED_ORIGIN : origin || '*';
    const cors = {
      'Access-Control-Allow-Origin': allow,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (ALLOWED_ORIGIN && origin !== ALLOWED_ORIGIN) return new Response('Forbidden', { status: 403, headers: cors });

    const url = new URL(request.url);
    const m = /^\/api\/v2\/([A-Za-z]+)$/.exec(url.pathname);
    if (request.method !== 'POST' || !m || !ALLOWED_PATHS.includes(m[1])) {
      return new Response('Not found', { status: 404, headers: cors });
    }
    const body = await request.text();
    if (body.length > 20000) return new Response('Too large', { status: 413, headers: cors });

    const upstream = await fetch(`${TARGET}/api/v2/${m[1]}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
      },
      body,
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { ...cors, 'Content-Type': upstream.headers.get('Content-Type') || 'application/json' },
    });
  },
};
