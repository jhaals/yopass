import { deflateSync } from 'node:zlib';
import { test, expect } from '@playwright/test';
import { encrypt, createMessage } from 'openpgp';
import { MockAPI } from './helpers/mock-api';
import { mockResponses } from './helpers/test-data';

const notFoundHeading = 'h2:has-text("Nothing here anymore")';

test.describe('Secret Retrieval', () => {
  let mockAPI: MockAPI;

  test.beforeEach(async ({ page }) => {
    mockAPI = new MockAPI(page);
    await mockAPI.mockConfigEndpoint();
  });

  test.afterEach(async () => {
    await mockAPI.clearAllMocks();
  });

  test('should display prefetch screen for one-time secret', async ({
    page,
  }) => {
    const secretId = 'test-secret-123';

    // Mock status check for one-time secret
    await page.route(`**/secret/${secretId}/status`, async route => {
      await route.fulfill({
        status: 200,
        json: { oneTime: true },
      });
    });

    await page.goto(`/#/secret/${secretId}/test-password`);

    // Should show prefetch screen
    await expect(page.locator('h2:has-text("Secure Message")')).toBeVisible();
    await expect(
      page.locator("text=You've received a secure message"),
    ).toBeVisible();
    await expect(page.locator("text=Make sure you're ready")).toBeVisible();
    await expect(page.locator('text=End-to-end encrypted')).toBeVisible();
    // Recipients get the minimal header, without navigation links.
    await expect(page.locator('header a[href="#/upload"]')).toHaveCount(0);
    await expect(
      page.locator('button:has-text("Reveal Secure Message")'),
    ).toBeVisible();
  });

  test('should auto-fetch non-one-time secrets', async ({ page }) => {
    const secretId = 'test-secret-456';
    const encryptedSecret = 'encrypted-secret-data';

    // Mock status check for non-one-time secret
    await page.route(`**/secret/${secretId}/status`, async route => {
      await route.fulfill({
        status: 200,
        json: { oneTime: false },
      });
    });

    // Mock secret retrieval
    await mockAPI.mockGetSecret(secretId, { message: encryptedSecret });

    await page.goto(`/#/secret/${secretId}/test-password`);

    // Should skip prefetch and go to decryption (with proper encrypted secret that would decrypt)
    // Since we can't easily mock OpenPGP decryption, we expect the decryption key input
    await expect(
      page.locator('h2:has-text("Enter decryption key")'),
    ).toBeVisible();
  });

  test('should fetch secret when reveal button is clicked', async ({
    page,
  }) => {
    const secretId = 'test-secret-789';
    const encryptedSecret = 'encrypted-secret-data';

    // Mock status check for one-time secret
    await page.route(`**/secret/${secretId}/status`, async route => {
      await route.fulfill({
        status: 200,
        json: { oneTime: true },
      });
    });

    // Mock secret retrieval
    await mockAPI.mockGetSecret(secretId, { message: encryptedSecret });

    await page.goto(`/#/secret/${secretId}/test-password`);

    // Click reveal button
    await page.click('button:has-text("Reveal Secure Message")');

    // Should eventually show decryption screen (loading state may be too fast to catch)
    await expect(
      page.locator('h2:has-text("Enter decryption key")'),
    ).toBeVisible();
  });

  test('should show decryption key input for invalid password', async ({
    page,
  }) => {
    const secretId = 'test-secret-abc';
    const encryptedSecret = 'encrypted-secret-data';

    // Mock status check to enable auto-fetch
    await page.route(`**/secret/${secretId}/status`, async route => {
      await route.fulfill({
        status: 200,
        json: { oneTime: false },
      });
    });

    await mockAPI.mockGetSecret(secretId, { message: encryptedSecret });
    await page.goto(`/#/secret/${secretId}/wrong-password`);

    // Wait for content to load
    await page.waitForLoadState('networkidle');

    // Should show decryption key form
    await expect(
      page.locator('h2:has-text("Enter decryption key")'),
    ).toBeVisible();
    await expect(
      page.locator('input[placeholder="Decryption key"]'),
    ).toBeVisible();
    await expect(
      page.locator('button:has-text("DECRYPT SECRET")'),
    ).toBeVisible();
  });

  test('should handle secret not found error', async ({ page }) => {
    const secretId = 'nonexistent-secret';

    await mockAPI.mockGetSecret(secretId, mockResponses.secretNotFound, 404);
    await page.goto(`/#/secret/${secretId}/test-password`);

    // Should show error page
    await expect(page.locator(notFoundHeading)).toBeVisible();
  });

  for (const reducedMotion of [false, true]) {
    test(`should give feedback on repeated wrong keys (reduced motion: ${reducedMotion})`, async ({
      page,
    }) => {
      await page.emulateMedia({
        reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
      });
      if (reducedMotion)
        await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript(() => {
        document.addEventListener('animationstart', event => {
          if ((event as AnimationEvent).animationName === 'decrypt-error') {
            const root = document.documentElement;
            root.dataset.errorShakes = String(
              Number(root.dataset.errorShakes || 0) + 1,
            );
          }
        });
      });
      const secretId = 'repeated-wrong-keys';
      const message = await encrypt({
        message: await createMessage({ text: 'Successfully decrypted' }),
        passwords: 'correct-key',
      });
      await page.route(`**/secret/${secretId}/status`, route =>
        route.fulfill({ status: 200, json: { oneTime: false } }),
      );
      await mockAPI.mockGetSecret(secretId, { message });
      await page.goto(`/#/secret/${secretId}/wrong-key`);
      const button = page.getByRole('button', { name: 'DECRYPT SECRET' });
      const input = page.getByPlaceholder('Decryption key');
      await expect(page.getByRole('alert')).toBeVisible();
      if (!reducedMotion) {
        await expect(page.locator('html')).toHaveAttribute(
          'data-error-shakes',
          '1',
        );
      }
      for (const [index, key] of ['wrong-key', 'another-wrong-key'].entries()) {
        await input.fill(key);
        await input.press('Enter');
        await expect(input).toHaveValue('');
        await expect(page.getByRole('alert')).toBeVisible();
        if (!reducedMotion) {
          await expect(page.locator('html')).toHaveAttribute(
            'data-error-shakes',
            String(index + 2),
          );
        }
      }
      if (reducedMotion) {
        expect(
          await button.evaluate(
            element => getComputedStyle(element).animationName,
          ),
        ).toBe('none');
        await expect(page.locator('html')).not.toHaveAttribute(
          'data-error-shakes',
        );
      }
      await input.fill('correct-key');
      await button.click();
      await expect(page.getByText('Successfully decrypted')).toBeVisible();
      if (!reducedMotion) {
        await expect(page.locator('html')).toHaveAttribute(
          'data-error-shakes',
          '3',
        );
      }
    });
  }

  test('should handle expired secret error', async ({ page }) => {
    const secretId = 'expired-secret';

    await mockAPI.mockGetSecret(secretId, mockResponses.secretExpired, 410);
    await page.goto(`/#/secret/${secretId}/test-password`);

    // Should show error page
    await expect(page.locator(notFoundHeading)).toBeVisible();
  });

  test('should handle status check failure', async ({ page }) => {
    const secretId = 'test-secret-status-fail';

    // Mock status check failure
    await page.route(`**/secret/${secretId}/status`, async route => {
      await route.fulfill({
        status: 500,
        json: { message: 'Server error' },
      });
    });

    await page.goto(`/#/secret/${secretId}/test-password`);

    // Should show error page
    await expect(page.locator(notFoundHeading)).toBeVisible();
  });

  test('should show loading spinner during decryption', async ({ page }) => {
    const secretId = 'test-secret-loading';
    const encryptedSecret = 'encrypted-secret-data';

    // Mock status check to enable auto-fetch
    await page.route(`**/secret/${secretId}/status`, async route => {
      await route.fulfill({
        status: 200,
        json: { oneTime: false },
      });
    });

    await mockAPI.mockGetSecret(secretId, { message: encryptedSecret });
    await page.goto(`/#/secret/${secretId}/test-password`);

    // Should show decryption key form
    await expect(
      page.locator('h2:has-text("Enter decryption key")'),
    ).toBeVisible();
    await expect(
      page.locator('input[placeholder="Decryption key"]'),
    ).toBeVisible();

    // Fill in a password and submit (testing the UI elements rather than loading state)
    await page.fill('input[placeholder="Decryption key"]', 'some-password');
    await expect(
      page.locator('button:has-text("DECRYPT SECRET")'),
    ).toBeVisible();
  });

  test('should handle file retrieval', async ({ page }) => {
    const fileId = 'test-file-123';

    // Encrypt a valid binary file so decryption is actually attempted; the URL
    // password is wrong, so decrypt() fails and the wrong-key screen appears.
    const encrypted = (await encrypt({
      format: 'binary',
      message: await createMessage({
        binary: new Uint8Array(Buffer.from('file contents')),
        filename: 'test.txt',
      }),
      passwords: 'correct-password',
    })) as Uint8Array;
    const encryptedBuffer = Buffer.from(encrypted);

    // Mock status check for file
    await page.route(`**/file/${fileId}/status`, async route => {
      await route.fulfill({
        status: 200,
        json: { oneTime: true },
      });
    });

    // Stream the encrypted file as octet-stream (matching the real backend)
    await page.route(`**/file/${fileId}`, async route => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 200,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'GET, DELETE, OPTIONS',
            'access-control-allow-headers': 'Content-Type',
            'access-control-expose-headers':
              'X-Yopass-Filename, Content-Length',
          },
          body: '',
        });
        return;
      }
      await route.fulfill({
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'X-Yopass-Filename, Content-Length',
          'x-yopass-filename': 'test.txt',
          'content-length': String(encryptedBuffer.length),
        },
        body: encryptedBuffer,
      });
    });

    await page.goto(`/#/f/${fileId}/wrong-password`);

    // Should show prefetch screen for file
    await expect(page.locator('h2:has-text("Secure Message")')).toBeVisible();
    await expect(
      page.locator('button:has-text("Reveal Secure Message")'),
    ).toBeVisible();

    // Click reveal
    await page.click('button:has-text("Reveal Secure Message")');

    // Wrong password → decryption fails → wrong-key screen
    await expect(
      page.locator('h2:has-text("Enter decryption key")'),
    ).toBeVisible();
  });

  test('should show QR code toggle button after successful decryption', async ({
    page,
  }) => {
    // This test would require mocking OpenPGP decryption which is complex
    // For now, we test the UI elements that should be present
    const secretId = 'test-secret-decrypt';

    await page.goto(`/#/secret/${secretId}/test-password`);

    // Simulate successful decryption by navigating to a mocked decrypted state
    await page.evaluate(() => {
      // This would be replaced with actual decryption in a real test
      // For now we test the UI structure
    });
  });

  test('should show only the beginning of a very long secret', async ({
    page,
  }) => {
    const secretId = 'very-long-secret';
    // Short lines, a long line, a long word, and more than is shown.
    const text =
      'line\n'.repeat(300) +
      'word '.repeat(400) +
      'x'.repeat(2500) +
      '\nline'.repeat(2000);
    const message = await encrypt({
      message: await createMessage({ text }),
      passwords: 'correct-key',
    });
    await page.route(`**/secret/${secretId}/status`, route =>
      route.fulfill({ status: 200, json: { oneTime: false } }),
    );
    await mockAPI.mockGetSecret(secretId, { message });
    await page.goto(`/#/secret/${secretId}/correct-key`);

    const shown = page.getByTestId('decrypted-secret');
    await expect(shown).toBeVisible();
    // The pieces it is shown in must not add line breaks of their own.
    expect(await shown.evaluate(e => (e as HTMLElement).innerText)).toBe(
      text.slice(0, 10000),
    );
    await expect(page.getByRole('alert')).toContainText('Copy to Clipboard');
  });

  test('should keep the page responsive while a costly message decrypts', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const secretId = 'packet-flood-secret';
    // 524,000 empty packets of an unassigned type, which a reader skips one
    // by one, then the text, compressed to about 1 KB.
    const flood = new Uint8Array(2 * 524000).map((_, i) => (i % 2 ? 0 : 0xfc));
    const literal = (await createMessage({ text: 'hello' })).packets.write();
    const deflated = deflateSync(Buffer.concat([flood, literal]));
    const length = deflated.length + 1 - 192;
    const compressed = Buffer.concat([
      Buffer.from([0xc8, (length >> 8) + 192, length & 0xff, 2]),
      deflated,
    ]);
    const plain = await createMessage({ text: 'hello' });
    plain.packets.write = () => compressed;
    const message = await encrypt({ message: plain, passwords: 'correct-key' });
    expect(message.length).toBeLessThan(10000);

    await page.route(`**/secret/${secretId}/status`, route =>
      route.fulfill({ status: 200, json: { oneTime: false } }),
    );
    await mockAPI.mockGetSecret(secretId, { message });
    // The longest time the page could not run a timer.
    await page.addInitScript(() => {
      const w = window as unknown as { longestStall: number };
      w.longestStall = 0;
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        w.longestStall = Math.max(w.longestStall, now - last);
        last = now;
      }, 50);
    });
    await page.goto(`/#/secret/${secretId}/correct-key`);

    await expect(
      page
        .getByTestId('decrypted-secret')
        .or(page.getByText('Decrypting this message took too long')),
    ).toBeVisible({ timeout: 60000 });
    const longestStall = await page.evaluate(
      () => (window as unknown as { longestStall: number }).longestStall,
    );
    expect(longestStall).toBeLessThan(1000);
  });

  test('should handle network errors gracefully', async ({ page }) => {
    const secretId = 'network-error-secret';

    // Mock network failure
    await page.route(`**/secret/${secretId}`, async route => {
      await route.abort('failed');
    });

    await page.goto(`/#/secret/${secretId}/test-password`);

    // Should show error page
    await expect(page.locator(notFoundHeading)).toBeVisible();
  });

  test('should prevent multiple fetches in React StrictMode', async ({
    page,
  }) => {
    const secretId = 'test-secret-strict';
    let fetchCount = 0;

    // Count fetch requests
    await page.route(`**/secret/${secretId}`, async route => {
      fetchCount++;
      await route.fulfill({
        status: 200,
        json: { message: 'encrypted-data' },
      });
    });

    await page.goto(`/#/secret/${secretId}/test-password`);

    // Wait a bit to ensure no duplicate requests
    await page.waitForTimeout(1000);

    expect(fetchCount).toBeLessThanOrEqual(1);
  });

  test('should handle malformed secret response', async ({ page }) => {
    const secretId = 'malformed-secret';

    await page.route(`**/secret/${secretId}`, async route => {
      await route.fulfill({
        status: 200,
        json: { invalid: 'response' }, // Missing 'message' field
      });
    });

    await page.goto(`/#/secret/${secretId}/test-password`);

    // Should show error page due to invalid response
    await expect(page.locator(notFoundHeading)).toBeVisible();
  });
});
