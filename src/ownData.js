// Mikro Barkod — kullanıcının kendi topladığı fiyat dosyası (txt/csv).
//
// YENİ (ada göre) biçim — barkod yazmak zorunda değilsin:
//   ürün adı ; mağaza ; fiyat ; tarih ; paket ; şube ; barkod
// ESKİ (barkodla başlayan) biçim de çalışır:
//   barkod ; mağaza ; fiyat ; tarih ; ürün adı ; marka ; paket ; kategori ; şube
//
// Barkodsuz satırlar, barkod okutulduğunda ürünün adıyla bulanık eşleştirilir (autoMatch / rankEntries).
import { canonicalCode, explainBarcode, parseMoney, parseSize, todayISO } from './lib.js';

const pad = (n) => String(n).padStart(2, '0');

export function parseDate(raw) {
  const s = String(raw ?? '').trim();
  let y, m, d, mt;
  if ((mt = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s))) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }
  else if ((mt = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2})$/.exec(s))) { d = +mt[1]; m = +mt[2]; y = 2000 + +mt[3]; }
  else if ((mt = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
  else return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/* ---------- Ad normalleştirme / eşleştirme ---------- */

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s*(kg|gr|g|lt|ml|cl|l|adet|ad)\b/i;
const TR = { 'ı': 'i', 'İ': 'i', 'ş': 's', 'Ş': 's', 'ç': 'c', 'Ç': 'c', 'ğ': 'g', 'Ğ': 'g', 'ö': 'o', 'Ö': 'o', 'ü': 'u', 'Ü': 'u' };
const STOP = new Set(['ve', 'ile', 'li', 'lu']);

export const fold = (s) => String(s ?? '').replace(/[ıİşŞçÇğĞöÖüÜ]/g, (ch) => TR[ch]).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function nameTokens(name) {
  const noSize = String(name ?? '').replace(SIZE_RE, ' ');
  return [...new Set(fold(noSize).split(' ').filter((t) => t.length >= 2 && !STOP.has(t)))];
}

const sizeKey = (p) => (p ? `${Math.round(p.qty * 1000) / 1000}${p.unit}` : '');
const tokEq = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

export function scoreEntry(entry, cand) {
  const tc = nameTokens(`${cand?.brand || ''} ${cand?.name || ''}`);
  if (!tc.length || !entry.tokens.length) return { score: 0, matched: 0, tcLen: tc.length };
  const matched = entry.tokens.filter((t) => tc.some((u) => tokEq(t, u))).length;
  let score = 0.8 * (matched / entry.tokens.length) + 0.2 * Math.min(1, matched / tc.length);
  score *= 0.7 + 0.1 * Math.min(matched, 3); // tek kelimelik genel kayıtlar (“Süt”) özel kayıtların önüne geçmesin
  const es = parseSize(entry.size);
  const cs = parseSize(cand?.size) || parseSize(cand?.name);
  if (es && cs && es.unit === cs.unit) {
    if (Math.abs(es.qty - cs.qty) <= 0.01 * Math.max(es.qty, cs.qty)) score = Math.min(1, score + 0.1);
    else score *= 0.4; // gramaj farklı: büyük ihtimalle başka paket
  }
  return { score, matched, tcLen: tc.length };
}

export function rankEntries(entries, cand) {
  return entries.map((entry) => ({ entry, ...scoreEntry(entry, cand) })).sort((a, b) => b.score - a.score);
}

// Yalnızca çok emin olunduğunda otomatik eşleştirir; yoksa null (kullanıcıya sorulur).
export function autoMatch(entries, cand) {
  const r = rankEntries(entries, cand);
  const top = r[0];
  if (!top || top.score < 0.85) return null;
  if (!(top.matched >= 2 || (top.entry.tokens.length === 1 && top.tcLen === 1))) return null;
  if (r[1] && top.score - r[1].score < 0.1) return null;
  return top.entry;
}

export function mergeOffers(...lists) {
  const best = new Map();
  for (const o of lists.flat()) {
    const k = fold(o.store);
    const cur = best.get(k);
    if (!cur || o.updated > cur.updated || (o.updated === cur.updated && o.price < cur.price)) best.set(k, o);
  }
  return [...best.values()].sort((a, b) => a.price - b.price);
}

/* ---------- Dosya ayrıştırma ---------- */

function splitLine(line) {
  const sep = line.includes(';') ? ';' : line.includes('\t') ? '\t' : line.includes('|') ? '|' : ';';
  return line.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
}

const clip = (s, n) => String(s ?? '').slice(0, n);

function putOffer(map, idBase, store, price, date, where) {
  const key = store.toLocaleLowerCase('tr');
  const cur = map.get(key);
  if (!cur || date > cur.updated || (date === cur.updated && price < cur.price)) {
    map.set(key, { id: `${idBase}-${key.replace(/\s+/g, '_')}`, store, price, updated: date, where: clip(where, 80), auto: true, src: 'own' });
  }
}

export function parseOwnData(text) {
  const byCode = new Map();
  const byName = new Map();
  const errors = [];
  const today = todayISO();
  let priceLines = 0;
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const c = splitLine(line);
    if (/^(barkod|ürün|urun)(\s*adı|\s*adi)?$/i.test(c[0])) return; // başlık satırı
    const fail = (msg) => errors.push({ line: i + 1, text: clip(line, 70), msg });
    if (c.length < 4) return fail('En az 4 alan gerekli: ürün adı ; mağaza ; fiyat ; tarih');

    const first = c[0].replace(/\s+/g, '');
    const oldFormat = /^\d{8,14}$/.test(first) || /e\+/i.test(first);
    let name, store, priceRaw, dateRaw, sizeRaw, where, brand = '', category = '', codeRaw = '';
    if (oldFormat) {
      [codeRaw, store, priceRaw, dateRaw, name = '', brand = '', sizeRaw = '', category = '', where = ''] = c;
    } else {
      [name, store, priceRaw, dateRaw, sizeRaw = '', where = '', codeRaw = ''] = c;
    }

    if (/e\+/i.test(codeRaw)) return fail('Barkod bozulmuş (Excel bilimsel gösterim). Hücreyi metin yap.');
    let code = '';
    if (codeRaw) {
      code = canonicalCode(codeRaw);
      const bad = explainBarcode(code);
      if (bad) return fail(bad);
    }
    store = clip(store, 60);
    if (!store) return fail('Mağaza adı boş.');
    const price = parseMoney(priceRaw);
    if (!(price > 0)) return fail('Fiyat geçersiz. Örnek: 42,90');
    const date = parseDate(dateRaw);
    if (!date) return fail('Tarih geçersiz. Örnek: 01.12.2026');
    if (date > today) return fail('Tarih ileri bir gün olamaz.');
    if (!code && !nameTokens(name).length) return fail('Ürün adı boş.');

    priceLines += 1;
    const sizeText = clip(sizeRaw || SIZE_RE.exec(name)?.[0] || '', 40);

    if (code) {
      const p = byCode.get(code) || { barcode: code, name: '', brand: '', size: '', category: '', offers: new Map() };
      if (!p.name && name) p.name = clip(name, 120);
      if (!p.brand && brand) p.brand = clip(brand, 60);
      if (!p.size && sizeText) p.size = sizeText;
      if (!p.category && category) p.category = clip(category, 60);
      putOffer(p.offers, `own-${code}`, store, price, date, where);
      byCode.set(code, p);
    } else {
      const tokens = nameTokens(name);
      const key = `${[...tokens].sort().join(' ')}|${sizeKey(parseSize(sizeText))}`;
      const e = byName.get(key) || { key, name: clip(name, 120), size: sizeText, tokens, offers: new Map() };
      putOffer(e.offers, `own-n-${key.replace(/[^a-z0-9]+/g, '_')}`, store, price, date, where);
      byName.set(key, e);
    }
  });

  const products = new Map();
  for (const [code, p] of byCode) {
    products.set(code, {
      barcode: code, name: p.name || `Ürün ${code}`, brand: p.brand, size: p.size, category: p.category,
      offers: [...p.offers.values()].sort((a, b) => a.price - b.price),
    });
  }
  const named = new Map();
  for (const [key, e] of byName) {
    named.set(key, { key, name: e.name, size: e.size, tokens: e.tokens, offers: [...e.offers.values()].sort((a, b) => a.price - b.price) });
  }
  return { products, named, errors, priceLines, productCount: products.size, namedCount: named.size };
}
