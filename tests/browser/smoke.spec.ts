import { test, expect } from '@playwright/test';

test('public pages and sample workspace render cleanly', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Harness Law/i);

  await page.goto('/signin');
  await expect(page.getByRole('heading', { name: /log in/i })).toBeVisible();
  await expect(page.getByRole('link', { name: /continue with apple/i })).toBeVisible();
  await expect(page.getByRole('link', { name: /continue with microsoft/i })).toBeVisible();

  await page.goto('/signup');
  await expect(page.getByRole('heading', { name: /sign up/i })).toBeVisible();

  await page.goto('/workspace?sample=1');
  await expect(page.getByText(/Maya Chen/i)).toBeVisible();
});
