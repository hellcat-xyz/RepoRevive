#!/usr/bin/env node
/**
 * Captures README screenshots from a running RepoRevive instance with real data (no mocks).
 *
 *   node scripts/capture-screenshots.mjs <finishedJobId> [liveJobId] [baseUrl]
 *
 * Writes docs/screenshots/{home,job,result}.png. `liveJobId` should be a job that is still running.
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const [finished, live, base = 'http://localhost:3000'] = process.argv.slice(2);
if (!finished || !/^[a-z0-9]{20,40}$/.test(finished) || (live && !/^[a-z0-9]{20,40}$/.test(live))) {
  console.error('usage: node scripts/capture-screenshots.mjs <finishedJobId> [liveJobId] [baseUrl]');
  process.exit(2);
}
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'screenshots');
await mkdir(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
try {
  await page.goto(base);
  await page.getByLabel('Public GitHub repository URL').fill('https://github.com/request/request');
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, 'home.png') });

  if (live) {
    await page.goto(`${base}/r/${live}`);
    await page.getByRole('log', { name: 'Execution log' }).waitFor();
    await page.waitForTimeout(4000);
    await page.screenshot({ path: path.join(out, 'job.png') });
  }

  await page.goto(`${base}/r/${finished}`);
  await page.getByTestId('final-coverage').waitFor({ timeout: 30_000 });
  await page.getByText('Resurrection report', { exact: true }).scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 330));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, 'result.png') });
  console.info(`screenshots written to ${out}`);
} finally {
  await browser.close();
}
