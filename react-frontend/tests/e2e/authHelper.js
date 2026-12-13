import { expect } from '@playwright/test';

export async function registerAndSignIn(page, {
  name = 'Test Owner',
  email = `owner_${Date.now()}_${Math.floor(Math.random() * 1000)}@teststore.com`,
  organization = 'Test Commercial Store',
  password = 'InventoryIQ@2026'
} = {}) {
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();

  // Register a fresh account via UI
  await page.getByRole('button', { name: /^Register$/i }).click();
  await page.locator('#fullName').fill(name);
  await page.locator('#email').fill(email);
  await page.locator('#organizationName').fill(organization);
  await page.locator('#password').fill(password);
  await page.locator('#confirmPassword').fill(password);
  await page.locator('#agreeTerms').check();
  await page.getByRole('button', { name: /Register Organization & Workspace/i }).click();

  // Sign in with newly registered account
  await expect(page.getByText(/Sign in to your InventoryIQ workspace/i)).toBeVisible();
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /Sign In/i }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Dashboard/i })).toBeVisible();

  // Wait briefly for New Device modal (shown on empty shop database) and dismiss it
  const startFreshBtn = page.getByRole('button', { name: /Start New Database/i });
  try {
    await startFreshBtn.waitFor({ state: 'visible', timeout: 3000 });
    await startFreshBtn.click();
    await expect(startFreshBtn).not.toBeVisible();
  } catch {
    // Modal not displayed
  }

  return { email, password };
}
