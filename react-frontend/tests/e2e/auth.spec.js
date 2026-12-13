import { test, expect } from '@playwright/test';
import { registerAndSignIn } from './authHelper';

test.describe('Workflow A: Authentication Flow & Route Protection', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.reload();
  });

  test('displays login screen for unauthenticated visitors without any demo auto-fill button', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(/Sign in to your InventoryIQ workspace/i)).toBeVisible();
    await expect(page.getByLabel(/^Email Address$/i)).toBeVisible();
    await expect(page.getByLabel(/^Password$/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Auto-Fill Demo Account/i })).not.toBeVisible();
  });

  test('registers a new account and authenticates successfully', async ({ page }) => {
    await registerAndSignIn(page);
    await expect(page.getByRole('heading', { level: 1, name: /Dashboard/i })).toBeVisible();
    await expect(page.locator('.page-header-subtitle')).toBeVisible();
  });

  test('logs out and redirects back to protected login screen', async ({ page }) => {
    await registerAndSignIn(page);

    // Sign out from Sidebar
    await page.getByRole('button', { name: /Sign Out/i }).first().click();

    // Verify back on Login page
    await expect(page.getByText(/Sign in to your InventoryIQ workspace/i)).toBeVisible();

    // Verify reload keeps user at login
    await page.reload();
    await expect(page.getByText(/Sign in to your InventoryIQ workspace/i)).toBeVisible();
  });
});
