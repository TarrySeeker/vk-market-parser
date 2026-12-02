// Финальная доводка каталога: докачать пропущенные фото, пересобрать CSV, свести отчёт.
// Запуск: node finalize.mjs <group_id>
import fs from 'fs'; import path from 'path';
const gid = process.argv[2];
const OUT = path.resolve('out', gid);
const dataPath = path.join(OUT, 'products.json');

const { execSync } = await import('child_process');
if (execSync('ps -eo args || true', { encoding: 'utf8' }).includes(`scrape.mjs ${gid}`)) {
  console.error(`! выкачка ${gid} ещё идёт`); process.exit(1);
}

const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

// 1. Докачиваем всё, чего нет на диске.
const missing = [];
for (const p of data.products) {
  p.photos.forEach((url, n) => {
    const file = `${p.id}_${n}.jpg`;
    if (!fs.existsSync(path.join(OUT, 'images', file))) missing.push({ p, url, file, n });
  });
}
console.log(`пропущенных фото: ${missing.length}`);
let ok = 0;
const CONC = 8;
let cur = 0;
await Promise.all(Array.from({ length: CONC }, async () => {
  while (cur < missing.length) {
    const m = missing[cur++];
    for (let i = 0; i < 4; i++) {
      try {
        const r = await fetch(m.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(40000) });
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 1000) { fs.writeFileSync(path.join(OUT, 'images', m.file), buf); ok++; break; }
        }
      } catch {}
      await new Promise(r => setTimeout(r, 1200 * (i + 1)));
    }
  }
}));
console.log(`дозакачано: ${ok}/${missing.length}`);

// 2. Приводим список images в соответствие тому, что реально лежит на диске.
for (const p of data.products) {
  p.images = p.photos.map((_, n) => `images/${p.id}_${n}.jpg`)
    .filter(rel => fs.existsSync(path.join(OUT, rel)));
}
fs.writeFileSync(dataPath, JSON.stringify(data, null, 1));

// 3. CSV.
const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
const csv = [['id','sku','title','price','currency','availability','stock','albums','category','description','url','images'].join(',')]
  .concat(data.products.map(p => [p.id, p.sku, p.title, p.price, p.currency, p.availability, p.stock_amount,
    p.albums.join(' | '), p.category.join(' / '), p.description, p.url, p.images.join(' | ')].map(esc).join(',')));
fs.writeFileSync(path.join(OUT, 'products.csv'), '﻿' + csv.join('\n'));

// 4. Отчёт.
const P = data.products;
const wantPhotos = P.reduce((s, p) => s + p.photos.length, 0);
const havePhotos = P.reduce((s, p) => s + p.images.length, 0);
console.log(`\n=== ${gid} ===`);
console.log(`товаров:        ${P.length}`);
console.log(`подборок:       ${data.albums.length}`);
console.log(`с артикулом:    ${P.filter(p => p.sku).length}`);
console.log(`с описанием:    ${P.filter(p => p.description?.length > 5).length}`);
console.log(`с ценой:        ${P.filter(p => p.price).length}`);
console.log(`с подборкой:    ${P.filter(p => p.albums.length).length}`);
console.log(`фото:           ${havePhotos}/${wantPhotos}` + (havePhotos < wantPhotos ? ` (не отдалось ${wantPhotos - havePhotos})` : ' — все'));
console.log(`товаров без фото: ${P.filter(p => !p.images.length).length}`);
