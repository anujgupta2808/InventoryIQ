import { test, expect } from '@playwright/test';
import { registerAndSignIn } from './authHelper';

test.describe('Workflow E: Data Backup & CSV Export', () => {
  test.beforeEach(async ({ page }) => {
    await registerAndSignIn(page);
  });

  test('exports JSON database snapshot and CSV table exports', async ({ page }) => {
    // 1. Navigate to Settings -> Data & Backups
    await page.getByRole('button', { name: /Settings/i }).first().click();
    await expect(page.getByRole('heading', { name: /Settings & Workspace/i })).toBeVisible();

    await page.getByRole('button', { name: /Data & Backups/i }).click();
    await expect(page.getByText('Export Verified JSON Backup')).toBeVisible();

    // 2. Download JSON Backup
    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Export Backup/i }).click()
    ]);
    expect(jsonDownload.suggestedFilename()).toMatch(/\.json$/i);

    // 3. Navigate to Analytics and Download CSV Report
    await page.getByRole('button', { name: /Analytics/i }).first().click();
    await expect(page.getByRole('heading', { name: /Analytics & Growth/i })).toBeVisible();

    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Export Report/i }).click()
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/i);
  });
});
