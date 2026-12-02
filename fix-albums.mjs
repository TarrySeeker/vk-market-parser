// Дособирает привязку товаров к подборкам (в первом проходе бралось лишь 12 из 91).
// Фото и карточки не трогает. Запуск: node fix-albums.mjs <group_id>
import fs from 'fs'; import path from 'path';
import { launch, go } from './lib.mjs';

const gid = process.argv[2];
const OUT = path.resolve('out', gid);
const dataPath = path.join(OUT, 'products.json');

const { execSync } = await import('child_process');
if (execSync('ps -eo args || true', { encoding: 'utf8' }).includes(`scrape.mjs ${gid}`)) {
  console.error(`! выкачка ${gid} ещё идёт — запустите после её завершения`); process.exit(1);
}

const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const { browser, page } = await launch();
let token = null;
page.on('request', r => { const pd = r.postData(); if (pd) { const m = pd.match(/access_token=(anonym\.[\w.\-]+)/); if (m) token = decodeURIComponent(m[1]); } });
await go(page, `https://vk.ru/market-${gid}`);
await page.waitForFunction(() => document.body.innerText.includes('₽'), null, { timeout: 45000 }).catch(()=>{});
await page.mouse.wheel(0, 6000); await page.waitForTimeout(4000);
if (!token) { console.error('нет токена'); process.exit(1); }

const call = (m, extra) => page.evaluate(async ({ m, extra, tok }) => {
  const b = new URLSearchParams({ access_token: tok, v: '5.288', lang: 'ru', ...extra });
  const r = await fetch(`https://api.vk.ru/method/${m}?v=5.288&client_id=6287487`, {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: b.toString() });
  return r.json();
}, { m, extra, tok: token });

// Полный список подборок.
const albums = [];
for (let off = 0; ; off += 100) {
  const ja = await call('market.getAlbums', { owner_id: '-' + gid, count: '100', offset: String(off) });
  const batch = (ja?.response?.items || []).map(a => ({ id: a.id, title: a.title, count: a.count }));
  albums.push(...batch);
  if (batch.length < 100 || albums.length >= (ja?.response?.count ?? 0)) break;
}
console.log(`подборок: ${albums.length}`);

const albumOf = new Map();
for (const al of albums) {
  for (let off = 0; off < al.count; off += 200) {
    const j = await call('market.get', { owner_id: '-' + gid, album_id: String(al.id), count: '200', offset: String(off) });
    for (const it of (j?.response?.items || [])) {
      if (!albumOf.has(it.id)) albumOf.set(it.id, []);
      if (!albumOf.get(it.id).includes(al.title)) albumOf.get(it.id).push(al.title);
    }
    await new Promise(r => setTimeout(r, 250));
  }
  process.stdout.write(`\r  ${albums.indexOf(al) + 1}/${albums.length}   `);
}
console.log();

let changed = 0;
for (const p of data.products) {
  const a = albumOf.get(p.id) || [];
  if (a.length && JSON.stringify(a) !== JSON.stringify(p.albums)) { p.albums = a; changed++; }
}
data.albums = albums;
fs.writeFileSync(dataPath, JSON.stringify(data, null, 1));
console.log(`обновлено товаров: ${changed} | теперь с подборкой: ${data.products.filter(p => p.albums.length).length}/${data.products.length}`);
await browser.close();
