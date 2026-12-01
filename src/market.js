// Mikro Barkod — canlı fiyat kaynağı: marketfiyati.org.tr (TÜBİTAK / Sanayi ve Teknoloji Bakanlığı)
// Barkoddan ürün adı için yedek kaynak: Open Food Facts.
// Not: Bu API resmi olarak belgelenmiş bir geliştirici API'si değildir; sitenin kendi uç noktalarıdır
// ve haber vermeden değişebilir. Tüm hatalar kullanıcıya anlaşılır biçimde döndürülür.

const API_HOST = 'https://api.marketfiyati.org.tr';
const OFF = 'https://world.openfoodfacts.org/api/v2/product/';

export const DEFAULT_LIVE = { on: true, proxy: '', lat: null, lon: null, km: 3 };
// Konum verilmezse (izin yok) ülkenin ortası kullanılır; sonuç az çıkabilir.
const FALLBACK = { lat: 39.9334, lon: 32.8597 };

export function cleanLive(v) {
  const o = v && typeof v === 'object' ? v : {};
  const num = (x) => (Number.isFinite(Number(x)) && x !== null && x !== '' ? Number(x) : null);
  const km = [1, 2, 3, 5, 10].includes(Number(o.km)) ? Number(o.km) : 3;
  const proxy = typeof o.proxy === 'string' ? o.proxy.trim().replace(/\/+$/, '') : '';
  return { on: o.on !== false, proxy: /^https:\/\//.test(proxy) ? proxy : '', lat: num(o.lat), lon: num(o.lon), km };
}

export class MarketError extends Error {
  constructor(kind, message, detail) {
    super(message);
    this.kind = kind; // 'network' | 'http' | 'empty' | 'off'
    this.detail = detail;
  }
}

function endpoint(cfg, path) {
  const base = cfg.proxy || API_HOST;
  return `${base}/api/v2/${path}`;
}

async function post(cfg, path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let res;
  try {
    res = await fetch(endpoint(cfg, path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new MarketError(
      'network',
      cfg.proxy
        ? 'Fiyat sunucusuna ulaşılamadı. İnternetini ve proxy adresini kontrol et.'
        : 'Tarayıcı fiyat sunucusuna doğrudan bağlanamadı (internet yok ya da sunucu başka sitelerden erişime kapalı). Ayarlar > Fiyat kaynağı bölümündeki proxy adımı bunu çözer.',
      String(e?.message || e),
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new MarketError('http', `Fiyat sunucusu hata döndürdü (${res.status}).`, `${path} → ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new MarketError('http', 'Fiyat sunucusunun yanıtı okunamadı.', `${path} → JSON değil`);
  }
}

/* ---------- Konum ---------- */

export function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Bu tarayıcı konum desteklemiyor.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      (e) => reject(new Error(e.code === 1 ? 'Konum izni verilmedi.' : 'Konum alınamadı.')),
      { enableHighAccuracy: false, timeout: 9000, maximumAge: 10 * 60 * 1000 },
    );
  });
}

function where(cfg) {
  return {
    latitude: cfg.lat ?? FALLBACK.lat,
    longitude: cfg.lon ?? FALLBACK.lon,
    distance: cfg.km,
  };
}

/* ---------- Şubeler ---------- */

async function nearestDepots(cfg) {
  try {
    const data = await post(cfg, 'nearest', where(cfg));
    const list = Array.isArray(data) ? data : data?.content || data?.depots || [];
    const ids = list.map((d) => d?.id ?? d?.depotId).filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
    return [...new Set(ids)].slice(0, 500);
  } catch (e) {
    if (e instanceof MarketError && e.kind === 'network') throw e; // ağ sorunu: devam etmenin anlamı yok
    return []; // şube listesi alınamazsa şubesiz denenir
  }
}

/* ---------- Dönüştürme ---------- */

const STORE_NAMES = {
  a101: 'A101', bim: 'BİM', sok: 'ŞOK', migros: 'Migros', carrefour: 'CarrefourSA', carrefoursa: 'CarrefourSA',
  hakmar: 'Hakmar', tarim_kredi: 'Tarım Kredi', tarimkredi: 'Tarım Kredi', macro: 'Macro', macrocenter: 'Macrocenter',
  metro: 'Metro', onur: 'Onur Market', file: 'File', bizim: 'Bizim Toptan',
};

export function prettyStore(raw) {
  const s = String(raw ?? '').trim();
  const key = s.toLocaleLowerCase('tr').replace(/[\s-]+/g, '_').replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ö/g, 'o').replace(/ü/g, 'u');
  if (STORE_NAMES[key]) return STORE_NAMES[key];
  return s ? s.charAt(0).toLocaleUpperCase('tr') + s.slice(1) : 'Market';
}

function isoDay(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(raw ?? ''));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// Zincir başına en ucuz şubeyi seçer.
export function offersFromItem(item, today) {
  const best = new Map();
  for (const d of item?.productDepotInfoList || []) {
    const price = Number(d?.price);
    if (!(price > 0)) continue;
    const store = prettyStore(d.marketAdi || d.marketName);
    const cur = best.get(store);
    if (!cur || price < cur.price) {
      best.set(store, {
        id: `auto-${store}-${item.id}`,
        store,
        price: Math.round(price * 100) / 100,
        updated: isoDay(d.indexTime) || today,
        where: String(d.depotName || '').slice(0, 80),
        auto: true,
      });
    }
  }
  return [...best.values()].sort((a, b) => a.price - b.price);
}

function sizeFromItem(item) {
  const w = String(item?.refinedVolumeOrWeight ?? '').trim();
  const u = String(item?.refinedQuantityUnit ?? '').trim();
  if (!w) return '';
  if (/[a-zA-ZçğıöşüÇĞİÖŞÜ]/.test(w)) return w; // "1 L", "3 KG" zaten birimli
  return u ? `${w} ${u}` : w;
}

function productFromItem(item, code, today, approx) {
  return {
    barcode: code,
    name: String(item.title || 'Adsız ürün'),
    brand: String(item.brand || ''),
    category: String((item.categories && item.categories[0]) || ''),
    size: sizeFromItem(item),
    mfId: String(item.id || ''),
    live: true,
    approx: !!approx,
    offers: offersFromItem(item, today),
  };
}

/* ---------- Open Food Facts (yalnız ad/marka/miktar için) ---------- */

export async function lookupOpenFoodFacts(code) {
  try {
    const res = await fetch(`${OFF}${encodeURIComponent(code)}.json?fields=product_name,product_name_tr,brands,quantity,categories`);
    if (!res.ok) return null;
    const d = await res.json();
    if (d?.status !== 1 || !d.product) return null;
    const name = d.product.product_name_tr || d.product.product_name || '';
    if (!name) return null;
    return {
      name,
      brand: String(d.product.brands || '').split(',')[0].trim(),
      size: String(d.product.quantity || ''),
      category: String(d.product.categories || '').split(',')[0].trim(),
    };
  } catch {
    return null;
  }
}

/* ---------- Ana akış ---------- */

const norm = (s) => String(s ?? '').toLocaleLowerCase('tr');

async function runSearch(cfg, path, extra) {
  const depots = await nearestDepotsCached(cfg);
  const body = { ...extra, ...where(cfg), pages: 0, size: 24 };
  if (depots.length) body.depots = depots;
  return post(cfg, path, body);
}

let depotCache = { key: '', ids: [], at: 0 };
async function nearestDepotsCached(cfg) {
  const key = `${cfg.lat}|${cfg.lon}|${cfg.km}|${cfg.proxy}`;
  if (depotCache.key === key && Date.now() - depotCache.at < 10 * 60 * 1000 && depotCache.ids.length) return depotCache.ids;
  const ids = await nearestDepots(cfg);
  depotCache = { key, ids, at: Date.now() };
  return ids;
}

// Barkodla ürünü ve mağaza fiyatlarını bulur. Bulunamazsa null döner.
export async function findByBarcode(cfg, code, today) {
  if (!cfg.on) throw new MarketError('off', 'Canlı fiyat kapalı. Ayarlar > Fiyat kaynağı bölümünden açabilirsin.');

  // 1) Doğrudan barkod kimliği; 2) barkodu arama metni olarak
  const attempts = [
    () => runSearch(cfg, 'searchByIdentity', { identity: code, identityType: 'barcode' }),
    () => runSearch(cfg, 'search', { keywords: code }),
  ];
  let lastHttp = null;
  for (const run of attempts) {
    try {
      const data = await run();
      const item = (data?.content || []).find((c) => offersFromItem(c, today).length) || (data?.content || [])[0];
      if (item) return productFromItem(item, code, today, false);
    } catch (e) {
      if (e instanceof MarketError && e.kind === 'network') throw e;
      lastHttp = e;
    }
  }

  // 3) Barkod eşleşmediyse ürün adını başka kaynaktan bulup ada göre ara (tahmini eşleşme)
  const off = await lookupOpenFoodFacts(code);
  if (off) {
    try {
      const data = await runSearch(cfg, 'search', { keywords: [off.brand, off.name].filter(Boolean).join(' ') });
      const items = data?.content || [];
      const brand = norm(off.brand);
      const item = items.find((c) => brand && norm(c.brand).includes(brand) && offersFromItem(c, today).length) || null;
      if (item) return productFromItem(item, code, today, true);
    } catch (e) {
      if (e instanceof MarketError && e.kind === 'network') throw e;
    }
    // Fiyat yok ama ürün adı biliniyor
    return { barcode: code, name: off.name, brand: off.brand, category: off.category, size: off.size, mfId: '', live: true, approx: false, offers: [] };
  }
  if (lastHttp) throw lastHttp;
  return null;
}

// Daha önce eşleşmiş ürünün fiyatlarını yeniler (kesin kimlikle).
export async function refreshOffers(cfg, product, today) {
  if (!cfg.on) throw new MarketError('off', 'Canlı fiyat kapalı.');
  if (product.mfId) {
    const data = await runSearch(cfg, 'searchByIdentity', { identity: product.mfId, identityType: 'id' });
    const item = (data?.content || [])[0];
    if (item) return offersFromItem(item, today);
    return [];
  }
  const found = await findByBarcode(cfg, product.barcode, today);
  return found ? found.offers : [];
}

/* ---------- Bağlantı testi ---------- */

export async function diagnose(cfg) {
  const steps = [];
  const t0 = Date.now();
  try {
    const ids = await nearestDepots(cfg);
    steps.push({ ok: ids.length > 0, text: ids.length ? `Yakın şube bulundu (${ids.length})` : 'Sunucuya ulaşıldı ama yakında şube dönmedi (yarıçapı artır)' });
  } catch (e) {
    steps.push({ ok: false, text: e.message });
    return steps;
  }
  try {
    const data = await runSearch(cfg, 'search', { keywords: 'süt' });
    const n = (data?.content || []).length;
    steps.push({ ok: n > 0, text: n ? `Ürün araması çalışıyor (${n} sonuç, ${Date.now() - t0} ms)` : 'Ürün araması boş döndü' });
  } catch (e) {
    steps.push({ ok: false, text: e.message });
  }
  return steps;
}

/* ---------- Muadil (benzer) ürünler ---------- */

function searchWords(product) {
  const drop = new Set(String(product.brand || '').toLocaleLowerCase('tr').split(/\s+/).filter(Boolean));
  const words = String(product.name || '')
    .split(/\s+/)
    .filter((w) => w && !/^\d/.test(w) && !/^(g|gr|kg|ml|l|lt|cl|adet|li|lu|lı|lü)$/i.test(w) && !drop.has(w.toLocaleLowerCase('tr')));
  return words.slice(0, 3).join(' ') || product.name || '';
}

// Aynı türden başka markalar. Kesin kimlik varsa API'nin "benzer ürün" uç noktası, yoksa ad araması.
export async function findSimilar(cfg, product, today) {
  if (!cfg.on) throw new MarketError('off', 'Canlı fiyat kapalı.');
  const keywords = searchWords(product);
  let items = [];
  if (product.mfId) {
    try {
      const data = await runSearch(cfg, 'searchSimilarProduct', { id: product.mfId, keywords });
      items = data?.content || [];
    } catch (e) {
      if (e instanceof MarketError && e.kind === 'network') throw e;
    }
  }
  if (!items.length && keywords) {
    const data = await runSearch(cfg, 'search', { keywords });
    items = data?.content || [];
  }
  const seen = new Set([String(product.mfId || '')]);
  const out = [];
  for (const it of items) {
    const id = String(it?.id || '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const offers = offersFromItem(it, today);
    if (!offers.length) continue;
    out.push({ id, name: String(it.title || ''), brand: String(it.brand || ''), size: sizeFromItem(it), offers });
  }
  return out.slice(0, 12);
}

/* ---------- Open Prices (Open Food Facts) — açık lisanslı, topluluk fiyatları ---------- */
// Veri ODbL 1.0 lisanslıdır: kaynak belirtilmelidir (arayüzde belirtiliyor).

const OPEN_PRICES = 'https://prices.openfoodfacts.org/api/v1/prices';

export async function fetchOpenPrices(code, today) {
  try {
    const url = `${OPEN_PRICES}?product_code=${encodeURIComponent(code)}&currency=TRY&order_by=-date&size=30`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    const best = new Map();
    for (const it of data?.items || []) {
      const price = Number(it?.price);
      if (!(price > 0)) continue;
      const loc = it.location || {};
      const store = prettyStore(loc.osm_brand || loc.osm_name || 'Market');
      if (best.has(store)) continue; // tarihe göre yeniden eskiye geliyor: her mağazanın en yenisi
      best.set(store, {
        id: `op-${store}-${it.id}`,
        store,
        price: Math.round(price * 100) / 100,
        updated: isoDay(it.date) || today,
        where: String(loc.osm_address_city || loc.osm_name || '').slice(0, 80),
        auto: true,
        src: 'op',
      });
    }
    return [...best.values()].sort((a, b) => a.price - b.price);
  } catch {
    return [];
  }
}

// Önce marketfiyati.org.tr, ek olarak Open Prices. Biri çalışmazsa diğeriyle devam edilir.
export async function findEverywhere(cfg, code, today) {
  let main = null;
  let mainErr = null;
  try {
    main = await findByBarcode(cfg, code, today);
  } catch (e) {
    mainErr = e;
  }
  const op = await fetchOpenPrices(code, today);
  if (main) {
    return { product: { ...main, offers: [...main.offers, ...op] }, warning: '' };
  }
  if (op.length) {
    const off = await lookupOpenFoodFacts(code);
    return {
      product: { barcode: code, name: off?.name || `Ürün ${code}`, brand: off?.brand || '', category: off?.category || '', size: off?.size || '', mfId: '', live: true, approx: false, offers: op },
      warning: mainErr ? mainErr.message : '',
    };
  }
  if (mainErr) throw mainErr;
  return null;
}

export async function refreshEverywhere(cfg, product, today) {
  let main = [];
  let mainErr = null;
  try {
    main = await refreshOffers(cfg, product, today);
  } catch (e) {
    mainErr = e;
  }
  const op = await fetchOpenPrices(product.barcode, today);
  if (mainErr && !op.length) throw mainErr;
  return [...main, ...op];
}
