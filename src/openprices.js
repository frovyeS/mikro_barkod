// Mikro Barkod — Open Prices'a (Open Food Facts) fiyat katkısı.
// YALNIZCA kullanıcının kendi gördüğü ve elle girdiği fiyatlar gönderilir; otomatik gelen
// (marketfiyati.org.tr / topluluk) fiyatlar asla gönderilmez. Etiket fotoğrafı kanıt olarak zorunludur.
// Veri ODbL 1.0 ile herkese açık yayımlanır.

const base = () => {
  let test = false;
  try { test = localStorage.getItem('mb_op_test') === '1'; } catch { /* yoksay */ }
  // Deneme için tarayıcı konsolunda: localStorage.setItem('mb_op_test','1') → gerçek veriye dokunmaz.
  return test ? 'https://prices.openfoodfacts.net' : 'https://prices.openfoodfacts.org';
};
const APP = 'app_name=mikro-barkod&app_version=1.1';

export class OpError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function readError(res) {
  let msg = `Sunucu hata döndürdü (${res.status}).`;
  try {
    const d = await res.json();
    if (typeof d?.detail === 'string') msg = d.detail;
    else if (d && typeof d === 'object') {
      const [k, v] = Object.entries(d)[0] || [];
      if (k) msg = `${k}: ${Array.isArray(v) ? v[0] : v}`;
    }
  } catch { /* yoksay */ }
  return new OpError(msg, res.status);
}

export async function login(username, password) {
  const body = new FormData();
  body.set('username', username.trim());
  body.set('password', password);
  let res;
  try {
    res = await fetch(`${base()}/api/v1/auth?${APP}`, { method: 'POST', body });
  } catch {
    throw new OpError('Open Prices sunucusuna ulaşılamadı.');
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new OpError('Kullanıcı adı veya şifre yanlış. (E-posta değil, Open Food Facts kullanıcı adı gerekir.)', res.status);
  }
  if (!res.ok) throw await readError(res);
  const d = await res.json();
  if (!d?.access_token && !d?.token) throw new OpError('Giriş yanıtı anlaşılamadı.');
  return d.access_token || d.token;
}

// Mağazayı OpenStreetMap'ten bulur (Open Prices mağazaları OSM kimliğiyle tanır).
export async function searchStores(query, lat, lon) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  let url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&accept-language=tr&q=${encodeURIComponent(q)}`;
  if (lat != null && lon != null) {
    const d = 0.2;
    url += `&viewbox=${lon - d},${lat + d},${lon + d},${lat - d}&bounded=1`;
  }
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch {
    throw new OpError('Harita araması yapılamadı.');
  }
  if (!res.ok) throw new OpError('Harita araması yapılamadı.');
  const list = await res.json();
  return (Array.isArray(list) ? list : [])
    .filter((r) => ['node', 'way', 'relation'].includes(r.osm_type) && r.osm_id)
    .map((r) => ({
      osm_id: Number(r.osm_id),
      osm_type: String(r.osm_type).toUpperCase(),
      name: r.name || String(r.display_name || '').split(',')[0],
      address: String(r.display_name || '').split(',').slice(1, 4).join(',').trim(),
    }));
}

// Fotoğrafı yüklemeden önce küçültür (mobil veri ve hız için).
export async function shrinkImage(file, max = 1600) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    return blob ? new File([blob], 'etiket.jpg', { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  }
}

export async function submitPrice({ token, file, store, code, price, date }) {
  const auth = { Authorization: `Bearer ${token}` };
  const img = await shrinkImage(file);

  const fd = new FormData();
  fd.set('file', img);
  fd.set('type', 'PRICE_TAG');
  fd.set('location_osm_id', String(store.osm_id));
  fd.set('location_osm_type', store.osm_type);
  fd.set('date', date);
  fd.set('currency', 'TRY');
  let up;
  try {
    up = await fetch(`${base()}/api/v1/proofs/upload?${APP}`, { method: 'POST', headers: auth, body: fd });
  } catch {
    throw new OpError('Fotoğraf yüklenemedi, bağlantını kontrol et.');
  }
  if (!up.ok) throw await readError(up);
  const proof = await up.json();

  let pr;
  try {
    pr = await fetch(`${base()}/api/v1/prices?${APP}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        product_code: code,
        type: 'PRODUCT',
        price,
        currency: 'TRY',
        price_is_discounted: false,
        date,
        location_osm_id: store.osm_id,
        location_osm_type: store.osm_type,
        proof_id: proof.id,
      }),
    });
  } catch {
    throw new OpError('Fiyat gönderilemedi, bağlantını kontrol et.');
  }
  if (!pr.ok) throw await readError(pr);
  return pr.json();
}
