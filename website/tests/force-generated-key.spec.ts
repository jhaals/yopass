import { test, expect } from '@playwright/test';
import { MockAPI } from './helpers/mock-api';

test.describe('Force Generated Key', () => {
  for (const [name, path, heading] of [
    ['text', '/', 'textarea[placeholder="Enter your secret..."]'],
    ['upload', '/#/upload', 'h2:has-text("Upload file")'],
  ]) {
    test(`hides the key toggle on the ${name} form`, async ({ page }) => {
      const mockAPI = new MockAPI(page);
      await mockAPI.mockConfigEndpoint({ FORCE_GENERATED_KEY: true });

      await page.goto('/');
      await page.goto(path);
      await expect(page.locator(heading)).toBeVisible();

      await expect(
        page.locator('label:has-text("Generate decryption key")'),
      ).not.toBeVisible();
      await expect(page.locator('#customPassword')).not.toBeVisible();
      // The other options are still offered.
      await expect(
        page.locator('label:has-text("One-time download")'),
      ).toBeVisible();
    });
  }
});
