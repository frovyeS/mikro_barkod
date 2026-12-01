// Mikro Barkod — kullanıcının kendi topladığı fiyat dosyası (txt/csv).
// Biçim: barkod ; mağaza ; fiyat ; tarih ; ürün adı ; marka ; paket ; kategori ; şube
import { canonicalCode, explainBarcode, parseMoney, todayISO } from './lib.js';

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

function splitLine(line) {
  const sep = line.includes(';') ? ';' : line.includes('\t') ? '\t' : line.includes('|') ? '|' : ';';
  return line.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
}

const clip = (s, n) => String(s ?? '').slice(0, n);

export function parseOwnData(text) {
  const products = new Map();
  const errors = [];
  const today = todayISO();
  let priceLines = 0;
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const c = splitLine(line);
    if (/^barkod$/i.test(c[0])) return; // başlık satırı
    const fail = (msg) => errors.push({ line: i + 1, text: clip(line, 70), msg });

    if (c.length < 4) return fail('En az 4 alan gerekli: barkod ; mağaza ; fiyat ; tarih');
    if (/e\+/i.test(c[0])) return fail('Barkod bozulmuş (Excel bilimsel gösterim). Hücreyi metin yap.');
    const code = canonicalCode(c[0]);
    const bad = explainBarcode(code);
    if (bad) return fail(bad);
    const store = clip(c[1], 60);
    if (!store) return fail('Mağaza adı boş.');
    const price = parseMoney(c[2]);
    if (!(price > 0)) return fail('Fiyat geçersiz. Örnek: 42,90');
    const date = parseDate(c[3]);
    if (!date) return fail('Tarih geçersiz. Örnek: 01.12.2026');
    if (date > today) return fail('Tarih ileri bir gün olamaz.');

    priceLines += 1;
    const prod = products.get(code) || { barcode: code, name: '', brand: '', size: '', category: '', offers: new Map() };
    if (!prod.name && c[4]) prod.name = clip(c[4], 120);
    if (!prod.brand && c[5]) prod.brand = clip(c[5], 60);
    if (!prod.size && c[6]) prod.size = clip(c[6], 40);
    if (!prod.category && c[7]) prod.category = clip(c[7], 60);

    const key = store.toLocaleLowerCase('tr');
    const cur = prod.offers.get(key);
    if (!cur || date > cur.updated || (date === cur.updated && price < cur.price)) {
      prod.offers.set(key, {
        id: `own-${code}-${key.replace(/\s+/g, '_')}`,
        store, price, updated: date, where: clip(c[8], 80), auto: true, src: 'own',
      });
    }
    products.set(code, prod);
  });

  const out = new Map();
  for (const [code, p] of products) {
    out.set(code, {
      barcode: code,
      name: p.name || `Ürün ${code}`,
      brand: p.brand, size: p.size, category: p.category,
      offers: [...p.offers.values()].sort((a, b) => a.price - b.price),
    });
  }
  return { products: out, errors, priceLines, productCount: out.size };
}
