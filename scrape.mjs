// Одноразовый парсер каталогов ВК Маркета.
// Запуск: node scrape.mjs <group_slug_или_id> [--no-images] [--limit N]
//
// Как это работает: VK выдаёт незалогиненному посетителю анонимный токен
// (access_token=anonym.…). Мы его перехватываем из запросов страницы и дальше
// зовём market.get / market.getItemCardWeb напрямую из контекста вкладки.
import fs from 'fs';
import path from 'path';
import { launch, go } from './lib.mjs';

const arg = process.argv[2];
if (!arg) { console.error('usage: node scrape.mjs <slug|id> [--no-images] [--limit N]'); process.exit(1); }
const NO_IMAGES = process.argv.includes('--no-images');
const LIMIT = (() => { const i = process.argv.indexOf('--limit'); return i > -1 ? +process.argv[i + 1] : Infinity; })();

const OUT = path.resolve('out', arg.replace(/[^\w-]/g, '_'));
fs.mkdirSync(path.join(OUT, 'images'), { recursive: true });

const { browser, page } = await launch();
let token = null;
page.on('request', r => {
  const pd = r.postData();
  if (pd) { const m = pd.match(/access_token=(anonym\.[\w.\-]+)/); if (m) token = decodeURIComponent(m[1]); }
});

// 1. Открываем витрину: получаем id сообщества и анонимный токен.
console.log(`[1/4] открываю сообщество ${arg}…`);
let gid = /^\d+$/.test(arg) ? arg : null;
if (!gid) {
  await go(page, `https://vk.ru/${arg}`);
  await page.waitForTimeout(5000);
  gid = await page.evaluate(() => {
    const a = [...document.querySelectorAll('a[href*="market-"]')].map(x => x.getAttribute('href')).find(Boolean);
    const m = a && a.match(/market-(\d+)/); return m ? m[1] : null;
  });
}
// Запасной путь: id сообщества есть в переменных страницы и в ссылках на wall/photo.
if (!gid) {
  gid = await page.evaluate(() => {
    const m = document.documentElement.innerHTML.match(/(?:"group_id"|owner_id"?[:=]\s*)-?(\d{6,})/);
    if (m) return m[1];
    const a = [...document.querySelectorAll('a[href*="-"]')].map(x => x.getAttribute('href') || '')
      .map(h => (h.match(/(?:wall|photo|market|album)-(\d{6,})/) || [])[1]).find(Boolean);
    return a || null;
  }).catch(() => null);
  if (gid) console.log(`      id найден запасным способом: ${gid}`);
}
if (!gid) { console.error('не нашёл id сообщества — передайте числовой id аргументом'); await browser.close(); process.exit(1); }

await go(page, `https://vk.ru/market-${gid}`);
await page.waitForFunction(() => document.body.innerText.includes('₽'), null, { timeout: 45000 }).catch(() => {});
await page.mouse.wheel(0, 6000);
await page.waitForTimeout(4000);
if (!token) { console.error('не удалось перехватить анонимный токен'); await browser.close(); process.exit(1); }
console.log(`      группа=${gid}, токен получен`);

// Все вызовы API идут из контекста страницы — так VK видит нормальный origin и куки.
const withTimeout = (p, ms, tag) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms ${tag}`)), ms)),
]);

const api = (method, params, pg = page) => withTimeout(pg.evaluate(async ({ method, params, tok }) => {
  const body = new URLSearchParams({ access_token: tok, v: '5.288', lang: 'ru', ...params });
  const r = await fetch(`https://api.vk.ru/method/${method}?v=5.288&client_id=6287487`, {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
  });
  return r.json();
}, { method, params, tok: token }), 45000, method);

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Токен живёт сутки, но при 5/27 ошибке проще перезабрать его перезагрузкой витрины.
async function apiRetry(method, params, tries = 4, pg = page) {
  for (let i = 1; i <= tries; i++) {
    try {
      const j = await api(method, params, pg);
      if (!j.error) return j;
      console.error(`   ! ${method}: ${j.error.error_msg}`);
      if ([5, 27, 29].includes(j.error.error_code)) {
        await go(pg, `https://vk.ru/market-${gid}`);
        await pg.waitForTimeout(6000);
      }
    } catch (e) {
      console.error(`   ! ${method}: ${e.message.split('\n')[0]}`);
      try { await go(pg, `https://vk.ru/market-${gid}`); await pg.waitForTimeout(5000); } catch {}
    }
    await sleep(2000 * i);
  }
  return null;
}

// 2. Подборки (категории магазина).
console.log('[2/4] читаю подборки…');
const sf = await apiRetry('market.getStorefront', { owner_id: '-' + gid, count: '24' });
// getStorefront отдаёт лишь первые подборки — полный список только через getAlbums.
const albums = [];
for (let off = 0; ; off += 100) {
  const ja = await apiRetry('market.getAlbums', { owner_id: '-' + gid, count: '100', offset: String(off) });
  const batch = (ja?.response?.items || []).map(a => ({ id: a.id, title: a.title, count: a.count }));
  albums.push(...batch);
  if (batch.length < 100 || albums.length >= (ja?.response?.count ?? 0)) break;
}
const total = Math.min(sf?.response?.items_count ?? 0, LIMIT);
console.log(`      подборок: ${albums.length}, товаров: ${sf?.response?.items_count} (беру ${total})`);

// 3. Список товаров постранично.
console.log('[3/4] выкачиваю список товаров…');
const items = [];
for (let offset = 0; offset < total; offset += 200) {
  const j = await apiRetry('market.get', { owner_id: '-' + gid, count: '200', offset: String(offset), fields: 'buttons,thumbs' });
  const batch = j?.response?.items || [];
  items.push(...batch);
  console.log(`      ${Math.min(items.length, total)}/${total}`);
  if (!batch.length) break;
  await sleep(400);
}
items.length = Math.min(items.length, total);

// Какие товары в какой подборке — market.get с album_id.
const albumOf = new Map();
for (const al of albums) {
  for (let offset = 0; offset < al.count; offset += 200) {
    const j = await apiRetry('market.get', { owner_id: '-' + gid, album_id: String(al.id), count: '200', offset: String(offset) });
    for (const it of (j?.response?.items || [])) {
      if (!albumOf.has(it.id)) albumOf.set(it.id, []);
      albumOf.get(it.id).push(al.title);
    }
    await sleep(300);
  }
  console.log(`      подборка "${al.title}" (${al.count})`);
}

// 4. Карточка каждого товара: полное описание, все фото, габариты, наличие.
console.log('[4/4] выкачиваю карточки товаров…');
const products = [];
const CONCURRENCY = 3;

// Возобновление: то, что уже собрано прошлым запуском, не перекачиваем.
const donePath = path.join(OUT, 'products.json');
const doneIds = new Set();
if (fs.existsSync(donePath)) {
  try {
    const prev = JSON.parse(fs.readFileSync(donePath, 'utf8'));
    for (const p of (prev.products || [])) { products.push(p); doneIds.add(p.id); }
    console.log(`      возобновляю: уже собрано ${products.length}`);
  } catch {}
}
// Пул воркеров: пока одна карточка ждёт сеть, соседние работают.
const queue = items.filter(it => !doneIds.has(it.id));
console.log(`      к выкачке: ${queue.length} (пропущено готовых: ${items.length - queue.length})`);
let cursor = 0, done = 0;

async function worker(pg) {
  while (true) {
    const idx = cursor++;
    if (idx >= queue.length) return;
    const it = queue[idx];
    const card = await apiRetry('market.getItemCardWeb', { item_id: String(it.id), owner_id: String(it.owner_id) }, 4, pg);
    const d = card?.response?.market_get_item?.item || it;

    const photos = (d.photos || []).map(ph => {
      const sizes = [...(ph.sizes || [])].sort((a, b) => (a.width * a.height) - (b.width * b.height));
      const best = sizes.find(s => s.type === 'base') || sizes[sizes.length - 1];
      return best?.url;
    }).filter(Boolean);

    const p = {
      id: d.id,
      owner_id: d.owner_id,
      vk_id: `${d.owner_id}_${d.id}`,
      url: d.market_url || `https://vk.ru/market/product/${d.seo_slug || ''}-${String(d.owner_id).replace('-', '')}-${d.id}`,
      title: d.title,
      sku: d.sku || null,
      price: d.price ? Number(d.price.amount) / 100 : null,
      price_text: d.price?.text || null,
      currency: d.price?.currency?.name || 'RUB',
      description: d.description || '',
      availability: d.availability,
      stock_amount: d.stock_amount ?? null,
      dimensions: d.dimensions || null,
      category: d.category ? [d.category.parent?.parent?.name, d.category.parent?.name, d.category.name].filter(Boolean) : [],
      albums: albumOf.get(d.id) || [],
      variants: d.variants_grid || null,
      photos,
      images: [],
    };

    if (!NO_IMAGES) {
      const results = await Promise.all(photos.map(async (url, n) => {
        const file = `${p.id}_${n}.jpg`;
        const dest = path.join(OUT, 'images', file);
        if (fs.existsSync(dest)) return file;
        return (await downloadImage(url, dest)) ? file : null;
      }));
      p.images = results.filter(Boolean).map(f => `images/${f}`);
    }

    products.push(p);
    done++;
    if (done % 25 === 0 || done === queue.length) {
      console.log(`      ${done}/${queue.length} (всего ${products.length})`);
      fs.writeFileSync(path.join(OUT, 'products.json'), JSON.stringify({ group_id: gid, albums, products }, null, 1));
    }
  }
}
const pages = [page];
for (let i = 1; i < CONCURRENCY; i++) {
  const pg = await page.context().newPage();
  await go(pg, `https://vk.ru/market-${gid}`);
  await pg.waitForTimeout(3000);
  pages.push(pg);
}
await Promise.all(pages.map(pg => worker(pg)));

async function downloadImage(url, dest) {
  // Фото на sun*.vkuserphoto.ru отдаются публично, браузер и куки не нужны.
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
        signal: AbortSignal.timeout(40000),
      });
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 1000) { fs.writeFileSync(dest, buf); return true; }
      }
    } catch {}
    await sleep(1000 * (i + 1));
  }
  console.error(`   ! фото не скачалось: ${url.slice(0, 80)}`);
  return false;
}

fs.writeFileSync(path.join(OUT, 'products.json'), JSON.stringify({ group_id: gid, albums, products }, null, 1));

// CSV — для быстрого просмотра и импорта.
const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
const csv = [['id','sku','title','price','currency','availability','stock','albums','category','description','url','images'].join(',')]
  .concat(products.map(p => [p.id, p.sku, p.title, p.price, p.currency, p.availability, p.stock_amount,
    p.albums.join(' | '), p.category.join(' / '), p.description, p.url, p.images.join(' | ')].map(esc).join(',')));
fs.writeFileSync(path.join(OUT, 'products.csv'), '﻿' + csv.join('\n'));

console.log(`\nГотово: ${products.length} товаров → ${OUT}`);
console.log(`  products.json / products.csv, фото: ${fs.readdirSync(path.join(OUT,'images')).length} шт.`);
await browser.close();
