import { expect, test } from '@playwright/test';
import { inProgress, loadFixture, mockApi } from './mock-api';

/**
 * Browser tests for the user journey. API responses are replayed from a recorded real run of
 * request/request (e2e/fixtures/request-request/SOURCE.md), so what the page shows is genuine engine output,
 * but nothing here runs the engine. One test calls the real server's validation without mocks.
 */
const recorded = loadFixture('request-request');
const ID = recorded.snapshot.id;

test.describe('homepage and submission', () => {
  test('loads with the form, examples and recent graves', async ({ page }) => {
    await mockApi(page, recorded);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: /Raise the dead repo/i })).toBeVisible();
    await expect(page.getByLabel('Public GitHub repository URL')).toBeVisible();
    await expect(page.getByRole('button', { name: /Exhume/i })).toBeEnabled();
    await expect(page.locator(`a[href="/r/${ID}"]`).first()).toBeVisible();
  });

  test('an invalid URL shows a useful error and sends nothing', async ({ page }) => {
    const api = await mockApi(page, recorded);
    await page.goto('/');
    const input = page.getByLabel('Public GitHub repository URL');
    await input.fill('https://gitlab.com/someone/project');
    await page.getByRole('button', { name: /Exhume/i }).click();
    await expect(page.getByText('Only public github.com repositories are supported.')).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await input.fill('https://github.com/only-owner');
    await expect(page.getByText('The URL must include an owner and a repository.')).toBeVisible();
    expect(api.posts).toEqual([]);
  });

  test('the real API rejects invalid URLs before any network or database call (no mocks)', async ({
    request,
  }) => {
    for (const url of ['https://gitlab.com/a/b', 'https://github.com/a', 'file:///etc/passwd']) {
      const res = await request.post('/api/resurrections', { data: { url } });
      expect(res.status(), url).toBe(400);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(['INVALID_URL', 'INVALID_BODY']).toContain(body.error.code);
      expect(body.error.message.length).toBeGreaterThan(5);
    }
    const notJson = await request.post('/api/resurrections', {
      headers: { 'content-type': 'application/json' },
      data: '{not json',
    });
    expect(notJson.status()).toBe(400);
  });

  test('submitting a repository opens its job page (patch-only by default)', async ({ page }) => {
    const api = await mockApi(page, inProgress(recorded));
    await page.goto('/');
    await page.getByLabel('Public GitHub repository URL').fill('https://github.com/request/request');
    await page.getByRole('button', { name: /Exhume/i }).click();
    await expect(page).toHaveURL(new RegExp(`/r/${ID}$`));
    expect(api.posts).toHaveLength(1);
    expect(api.posts[0]).toMatchObject({
      url: 'https://github.com/request/request',
      publishMode: 'PATCH_ONLY',
    });
  });
});

test.describe('job page', () => {
  test('shows live progress from the event stream and can be cancelled', async ({ page }) => {
    const api = await mockApi(page, inProgress(recorded));
    await page.goto(`/r/${ID}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('request/request');
    await expect(page.getByRole('status', { name: 'Health: Repairing' })).toBeVisible();
    const stages = page.getByRole('list', { name: 'Resurrection stages' });
    await expect(stages.locator('[aria-current="step"]')).toContainText('Repair');
    const log = page.getByRole('log', { name: 'Execution log' });
    await expect(log).toContainText('install failed (exit 1)', { timeout: 10_000 });
    await expect(log).toContainText('Found: Peer dependency conflict');
    await expect(page.getByText('No repairs yet.', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Cancelling…' })).toBeDisabled();
    expect(api.cancels).toEqual([ID]);
  });

  test('a finished job shows real results with clear verification labels', async ({ page }) => {
    await mockApi(page, recorded);
    await page.goto(`/r/${ID}`);
    const report = recorded.snapshot.report as {
      health: string;
      coverage: { level: string };
      modifiedFiles: { path: string }[];
      detection?: { confidence: number };
    };

    // Repository overview.
    await expect(
      page.getByText(`commit ${String(recorded.snapshot.commitSha).slice(0, 10)}`, { exact: true }),
    ).toBeVisible();
    const eco = page.getByRole('region', { name: 'Detected project' });
    await expect(eco).toContainText('Node.js');
    await expect(eco).toContainText('npm');
    if (report.detection)
      await expect(page.getByTestId('detection-confidence')).toContainText(
        report.detection.confidence.toFixed(2),
      );

    // Final report: health, honest coverage, labels that separate verified fixes from suggestions.
    await expect(page.getByRole('status', { name: 'Health: Partially Revived' })).toBeVisible();
    await expect(page.getByTestId('final-coverage')).toContainText(report.coverage.level);
    const attempts = page.getByRole('region', { name: 'Repair attempts' });
    await expect(attempts.getByText('Restore npm 6 peer-dependency behaviour')).toBeVisible();
    await expect(
      attempts.locator('li').filter({ hasText: 'legacy-peer-deps' }).getByText('Verified', { exact: true }),
    ).toBeVisible();
    await expect(
      attempts
        .locator('li')
        .filter({ hasText: 'Manual follow-up' })
        .getByText(/Suggestion/),
    ).toBeVisible();

    // Recovery: root cause with evidence, before/after, files actually in the patch.
    await expect(page.getByRole('heading', { name: 'Cause of death' })).toBeVisible();
    await page.getByText('Evidence from the log').first().click();
    await expect(page.getByText(/npm error code ERESOLVE/).first()).toBeVisible();
    const files = page.getByRole('region', { name: 'Files in the patch' });
    for (const f of report.modifiedFiles) await expect(files).toContainText(f.path);

    // Diff preview of the verified patch.
    await page.getByRole('button', { name: 'View full diff' }).click();
    await expect(page.getByText('legacy-peer-deps=true').last()).toBeVisible();
  });

  test('all three artifacts download with the right names and content', async ({ page }) => {
    await mockApi(page, recorded);
    await page.goto(`/r/${ID}`);
    const downloads = page.getByLabel('Downloads');
    // The browser starts a real download with the right file name; the content is then fetched from the same
    // URL (Chromium cancels downloads whose bodies come from a mocked route, so the stream itself is not read).
    const grab = async (name: RegExp) => {
      const link = downloads.getByRole('link', { name });
      const href = await link.getAttribute('href');
      const [d] = await Promise.all([page.waitForEvent('download'), link.click()]);
      const res = await page.evaluate(async (url) => {
        const r = await fetch(url!);
        return { status: r.status, disposition: r.headers.get('content-disposition'), body: await r.text() };
      }, href);
      expect(res.status).toBe(200);
      expect(res.disposition).toContain(`filename="${d.suggestedFilename()}"`);
      return { name: d.suggestedFilename(), body: res.body };
    };
    const patch = await grab(/Download verified \.patch/);
    expect(patch.name).toBe('request-request-revived.patch');
    expect(patch.body).toContain('diff --git a/.npmrc b/.npmrc');
    const md = await grab(/Report \(\.md\)/);
    expect(md.name).toBe('request-request-resurrection-report.md');
    expect(md.body).toContain('# RepoRevive report: request/request');
    const json = await grab(/Report \(\.json\)/);
    expect(json.name).toBe('request-request-resurrection-report.json');
    expect((JSON.parse(json.body) as { repo: { name: string } }).repo.name).toBe('request');
  });

  test('an unknown job shows an empty-grave message', async ({ page }) => {
    await page.route('**/api/resurrections/cunknownjob000000000000', (r) =>
      r.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'No such resurrection.' } } }),
    );
    await page.route('**/api/github/status', (r) =>
      r.fulfill({ json: { configured: false, connected: false } }),
    );
    await page.goto('/r/cunknownjob000000000000');
    await expect(page.getByText('This grave is empty.')).toBeVisible();
    await expect(page.getByText('No such resurrection.')).toBeVisible();
  });

  test('the layout does not overflow horizontally', async ({ page }) => {
    await mockApi(page, recorded);
    await page.goto(`/r/${ID}`);
    await expect(page.getByTestId('final-coverage')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
