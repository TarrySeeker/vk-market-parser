import { chromium } from 'playwright-core';
// Путь к Chrome/Chromium; без него берётся браузер из `npx playwright install chromium`.
export const CHROME = process.env.CHROME_PATH || undefined;

export async function launch() {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-quic'] });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1400, height: 1200 }, locale: 'ru-RU',
  });
  const page = await ctx.newPage();
  return { browser, ctx, page };
}

// VK иногда таймаутит и показывает антибот-челлендж — просто повторяем.
export async function go(page, url, { tries = 4, settle = 3000 } = {}) {
  for (let i = 1; i <= tries; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(settle);
      if ((await page.title()).includes('робот')) {
        const b = page.locator('text=Продолжить').first();
        if (await b.count()) await b.click().catch(() => {});
        await page.waitForTimeout(7000);
      }
      return true;
    } catch (e) {
      console.error(`  retry ${i}/${tries}: ${e.message.split('\n')[0]}`);
      await page.waitForTimeout(3000 * i);
    }
  }
  return false;
}
