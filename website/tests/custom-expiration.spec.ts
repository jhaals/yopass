import { test, expect } from '@playwright/test';
import { MockAPI } from './helpers/mock-api';

const now = new Date('2026-10-05T10:00:00Z');
function pickerDate(seconds: number) {
  return new Date(now.getTime() + seconds * 1000).toISOString().slice(0, 16);
}
test.use({ timezoneId: 'UTC' });
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(now);
});

const customConfig = {
  ALLOW_CUSTOM_EXPIRATION: true,
  MIN_EXPIRATION: 60,
  MAX_EXPIRATION: 7776000,
  SECRET_REQUESTS: true,
};

for (const path of ['/', '/#/upload', '/#/request']) {
  test(`custom duration and validation on ${path}`, async ({
    page,
  }, testInfo) => {
    const api = new MockAPI(page);
    await api.mockConfigEndpoint(customConfig);
    await page.goto(path);
    await page.getByRole('radio', { name: 'Custom', exact: true }).check();
    // Filling the field programmatically does not dismiss Firefox's native popup.
    await page.keyboard.press('Escape');
    await page
      .getByLabel('Expiration date and time', { exact: true })
      .fill(pickerDate(91 * 86400));
    await expect(page.getByRole('alert')).toContainText(
      'between 1 minute and 90 days from now',
    );
    await expect(
      page.getByLabel('Expiration date and time', { exact: true }),
    ).toHaveAttribute('aria-invalid', 'true');
    await page
      .getByLabel('Expiration date and time', { exact: true })
      .fill(pickerDate(90 * 86400));
    await expect(
      page.getByLabel('Expiration date and time', { exact: true }),
    ).toHaveAttribute('aria-invalid', 'false');
    if (path === '/') {
      await page.screenshot({
        path: testInfo.outputPath('expiration-desktop.png'),
        fullPage: true,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(
        page.getByLabel('Expiration date and time', { exact: true }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath('expiration-mobile.png'),
        fullPage: true,
      });
    }
    await page.getByRole('radio', { name: 'One Day', exact: true }).check();
    await expect(
      page.getByLabel('Expiration date and time', { exact: true }),
    ).not.toBeVisible();
  });
}

test('creates a text secret with 90-day expiration', async ({ page }) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint(customConfig);
  await api.mockCreateSecret({
    message: '123e4567-e89b-42d3-a456-426614174000',
  });
  await page.goto('/');
  await page.getByRole('radio', { name: 'Custom', exact: true }).check();
  // Filling the field programmatically does not dismiss Firefox's native popup.
  await page.keyboard.press('Escape');
  await page
    .getByLabel('Expiration date and time', { exact: true })
    .fill(pickerDate(90 * 86400));
  await page.locator('textarea').fill('custom lifetime');
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Secret stored securely' }),
  ).toBeVisible();
  expect(api.getLastRequest('/secret')?.payload).toMatchObject({
    expiration: 7776000,
  });
});

test('uploads a file with a custom default', async ({ page }) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint({ ...customConfig, DEFAULT_EXPIRY: 7776000 });
  await api.mockUploadFile({ message: '123e4567-e89b-42d3-a456-426614174000' });
  await page.goto('/#/upload');
  await expect(
    page.getByLabel('Expiration date and time', { exact: true }),
  ).toHaveValue(pickerDate(90 * 86400));
  await page.locator('input[type="file"]').setInputFiles({
    name: 'secret.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('secret'),
  });
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Secret stored securely' }),
  ).toBeVisible();
  expect(api.getLastRequest('/create/file')?.payload).toMatchObject({
    expiration: 7776000,
  });
});

test('creates a request with custom expiration', async ({ page }) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint({ ...customConfig, DEFAULT_EXPIRY: 7776000 });
  let expiration: number | undefined;
  await page.route('**/request', async route => {
    expiration = route.request().postDataJSON().expiration;
    await route.fulfill({
      json: {
        id: '123e4567-e89b-42d3-a456-426614174000',
        token: 'request-token',
        expires_at: Math.floor(Date.now() / 1000) + 7776000,
      },
    });
  });
  await page.goto('/#/request');
  await expect(
    page.getByLabel('Expiration date and time', { exact: true }),
  ).toHaveValue(pickerDate(90 * 86400));
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Request created' }),
  ).toBeVisible();
  expect(expiration).toBe(7776000);
});

test('renders forced custom durations', async ({ page }) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint({ ...customConfig, FORCE_EXPIRATION: 7776000 });
  await page.goto('/');
  await expect(page.getByText('Secret will expire in 90 days')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Custom' })).not.toBeVisible();
});

test('hides custom expiration by default and filters presets outside bounds', async ({
  page,
}) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint({});
  await page.goto('/');
  await expect(page.getByRole('radio', { name: 'Custom' })).not.toBeVisible();
  await api.mockConfigEndpoint({
    ...customConfig,
    MIN_EXPIRATION: 86400,
    DEFAULT_EXPIRY: 86400,
  });
  await page.reload();
  await expect(page.getByRole('radio', { name: 'One Hour' })).not.toBeVisible();
  await expect(page.getByRole('radio', { name: 'One Day' })).toBeChecked();
});

test('recalculates the remaining lifetime after time spent editing', async ({
  page,
}) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint(customConfig);
  await api.mockCreateSecret({
    message: '123e4567-e89b-42d3-a456-426614174000',
  });
  await page.goto('/');
  await page.getByRole('radio', { name: 'Custom', exact: true }).check();
  // Filling the field programmatically does not dismiss Firefox's native popup.
  await page.keyboard.press('Escape');
  await page
    .getByLabel('Expiration date and time', { exact: true })
    .fill(pickerDate(86400));
  await page.clock.setFixedTime(new Date(now.getTime() + 600000));
  await page.locator('textarea').fill('selected deadline');
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Secret stored securely' }),
  ).toBeVisible();
  expect(api.getLastRequest('/secret')?.payload).toMatchObject({
    expiration: 85800,
  });
});

test('rejects past, empty, and too-soon dates', async ({ page }) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint(customConfig);
  await api.mockCreateSecret({
    message: '123e4567-e89b-42d3-a456-426614174000',
  });
  await page.goto('/');
  await page.getByRole('radio', { name: 'Custom', exact: true }).check();
  // Filling the field programmatically does not dismiss Firefox's native popup.
  await page.keyboard.press('Escape');
  const picker = page.getByLabel('Expiration date and time', { exact: true });
  for (const value of [pickerDate(-3600), pickerDate(0), '']) {
    await picker.fill(value);
    await expect(picker).toHaveAttribute('aria-invalid', 'true');
    await page.locator('textarea').fill('invalid date');
    await page.locator('button[type="submit"]').click();
    expect(api.getLastRequest('/secret')).toBeUndefined();
  }
  await picker.fill(pickerDate(60));
  await expect(picker).toHaveAttribute('aria-invalid', 'false');
});

test('uses the browser local time zone', async ({ browser }) => {
  const context = await browser.newContext({ timezoneId: 'Europe/Stockholm' });
  try {
    const page = await context.newPage();
    await page.clock.setFixedTime(now);
    const api = new MockAPI(page);
    await api.mockConfigEndpoint(customConfig);
    await api.mockCreateSecret({
      message: '123e4567-e89b-42d3-a456-426614174000',
    });
    await page.goto('/');
    await page.getByRole('radio', { name: 'Custom', exact: true }).check();
    // Filling the field programmatically does not dismiss Firefox's native popup.
    await page.keyboard.press('Escape');
    await page
      .getByLabel('Expiration date and time', { exact: true })
      .fill('2026-10-06T12:00');
    await expect(
      page.getByText('Times are in your local time zone (Europe/Stockholm).'),
    ).toBeVisible();
    await page.locator('textarea').fill('local deadline');
    await page.locator('button[type="submit"]').click();
    await expect(
      page.getByRole('heading', { name: 'Secret stored securely' }),
    ).toBeVisible();
    expect(api.getLastRequest('/secret')?.payload).toMatchObject({
      expiration: 86400,
    });
  } finally {
    await context.close();
  }
});

test('opens the date picker immediately when Custom is clicked, including repeat clicks', async ({
  page,
}) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint(customConfig);
  await page.addInitScript(() => {
    const prototype = HTMLInputElement.prototype;
    const original = prototype.showPicker;
    Object.defineProperty(prototype, 'showPicker', {
      configurable: true,
      value: function (this: HTMLInputElement) {
        this.dataset.pickerOpened = String(
          Number(this.dataset.pickerOpened ?? 0) + 1,
        );
        this.dataset.pickerActivated = String(
          navigator.userActivation.isActive,
        );
        original?.call(this);
      },
    });
  });
  await page.goto('/');
  const custom = page.getByRole('radio', { name: 'Custom', exact: true });
  const picker = page.getByLabel('Expiration date and time', { exact: true });
  await custom.click();
  await expect(picker).toBeFocused();
  await expect(picker).toHaveAttribute('data-picker-opened', '1');
  await expect(picker).toHaveAttribute('data-picker-activated', 'true');
  await page.keyboard.press('Escape');
  await custom.click();
  await expect(picker).toHaveAttribute('data-picker-opened', '2');
});

test('focuses the date field when the browser has no programmatic picker', async ({
  page,
}) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint(customConfig);
  await page.addInitScript(() => {
    Object.defineProperty(HTMLInputElement.prototype, 'showPicker', {
      configurable: true,
      value: undefined,
    });
  });
  await page.goto('/');
  await page.getByRole('radio', { name: 'Custom', exact: true }).click();
  await expect(
    page.getByLabel('Expiration date and time', { exact: true }),
  ).toBeFocused();
});

test('keeps narrow expiration policies usable while editing', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(now.getTime() + 30000));
  const api = new MockAPI(page);
  await api.mockConfigEndpoint({
    ...customConfig,
    MAX_EXPIRATION: 61,
    DEFAULT_EXPIRY: 61,
  });
  await api.mockCreateSecret({
    message: '123e4567-e89b-42d3-a456-426614174000',
  });
  await page.goto('/');
  const duration = page.getByRole('combobox', { name: 'Custom', exact: true });
  await expect(duration).toHaveValue('61');
  await duration.selectOption('60');
  await page.clock.setFixedTime(new Date(now.getTime() + 30000 + 30000));
  await page.locator('textarea').fill('narrow expiration policy');
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Secret stored securely' }),
  ).toBeVisible();
  expect(api.getLastRequest('/secret')?.payload).toMatchObject({
    expiration: 60,
  });
});

test('keyboard selection of Custom submits the displayed deadline', async ({
  page,
}) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint(customConfig);
  await api.mockCreateSecret({
    message: '123e4567-e89b-42d3-a456-426614174000',
  });
  await page.goto('/');
  await page.getByRole('radio', { name: 'One Day', exact: true }).check();
  await page.getByRole('radio', { name: 'One Week', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  const picker = page.getByLabel('Expiration date and time', { exact: true });
  await expect(picker).toBeFocused();
  await expect(picker).toHaveValue(pickerDate(86400));
  await page.locator('textarea').fill('keyboard deadline');
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Secret stored securely' }),
  ).toBeVisible();
  expect(api.getLastRequest('/secret')?.payload).toMatchObject({
    expiration: 86400,
  });
});

for (const path of ['/', '/#/upload', '/#/request']) {
  test(`seeds the first custom deadline from the current preset and time on ${path}`, async ({
    page,
  }) => {
    const api = new MockAPI(page);
    await api.mockConfigEndpoint(customConfig);
    await page.goto(path);
    await page.getByRole('radio', { name: 'One Day', exact: true }).check();
    await page.clock.setFixedTime(new Date(now.getTime() + 2 * 3600000));
    await page.getByRole('radio', { name: 'Custom', exact: true }).click();
    await page.keyboard.press('Escape');
    const picker = page.getByLabel('Expiration date and time', { exact: true });
    await expect(picker).toHaveValue(pickerDate(86400 + 7200));
    await expect(picker).toHaveAttribute('aria-invalid', 'false');

    // Once a custom deadline is chosen, presets and elapsed time must not reset it.
    await picker.fill(pickerDate(3 * 86400));
    await page.getByRole('radio', { name: 'One Week', exact: true }).check();
    await page.clock.setFixedTime(new Date(now.getTime() + 3 * 3600000));
    await page.getByRole('radio', { name: 'Custom', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveValue(pickerDate(3 * 86400));
    await expect(picker).toHaveAttribute('aria-invalid', 'false');
  });
}

test('clamps a deadline past the maximum when editing finishes', async ({
  page,
}) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint(customConfig);
  await page.goto('/');
  await page.getByRole('radio', { name: 'Custom', exact: true }).check();
  await page.keyboard.press('Escape');
  const picker = page.getByLabel('Expiration date and time', { exact: true });
  const status = page
    .getByRole('group', { name: 'Deleted automatically after' })
    .getByRole('status');
  await picker.fill(pickerDate(91 * 86400));
  // Still invalid while the field has focus: nothing moves under the user.
  await expect(page.getByRole('alert')).toBeVisible();
  await picker.blur();
  await expect(picker).toHaveValue(pickerDate(90 * 86400));
  await expect(picker).toHaveAttribute('aria-invalid', 'false');
  await expect(status).toContainText('set to the latest allowed time');
  // The announced deadline carries its time zone.
  await expect(status).toContainText('UTC');
  // Editing back into range clears the warning.
  await picker.fill(pickerDate(86400));
  await expect(status).toBeEmpty();
  // Below the minimum stays invalid and is never moved.
  await picker.fill(pickerDate(-3600));
  await picker.blur();
  await expect(picker).toHaveValue(pickerDate(-3600));
  await expect(picker).toHaveAttribute('aria-invalid', 'true');
});

// Ctrl/Cmd+Enter is also the text form's submit shortcut.
for (const key of ['Enter', 'ControlOrMeta+Enter']) {
  test(`${key} clamps a deadline past the maximum and holds that submission`, async ({
    page,
  }) => {
    const api = new MockAPI(page);
    await api.mockConfigEndpoint(customConfig);
    await api.mockCreateSecret({
      message: '123e4567-e89b-42d3-a456-426614174000',
    });
    await page.goto('/');
    await page.locator('textarea').fill('clamped on enter');
    await page.getByRole('radio', { name: 'Custom', exact: true }).check();
    await page.keyboard.press('Escape');
    const picker = page.getByLabel('Expiration date and time', { exact: true });
    const status = page
      .getByRole('group', { name: 'Deleted automatically after' })
      .getByRole('status');
    await picker.fill(pickerDate(91 * 86400));
    await picker.press(key);
    await expect(picker).toHaveValue(pickerDate(90 * 86400));
    await expect(status).toContainText('set to the latest allowed time');
    expect(api.getLastRequest('/secret')).toBeUndefined();
    // The next Enter submits the adjusted deadline.
    await picker.press(key);
    await expect(
      page.getByRole('heading', { name: 'Secret stored securely' }),
    ).toBeVisible();
    expect(api.getLastRequest('/secret')?.payload).toMatchObject({
      expiration: 90 * 86400,
    });
  });
}

// On 2017-11-05 New York repeats 01:00-01:59 (EDT, then EST at 06:00Z).
// Parsing a repeated local time picks the earlier occurrence.
test.describe('repeated daylight saving hour', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('keeps a valid deadline that only looks later than the maximum', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2017-11-05T04:30:00Z'));
    const api = new MockAPI(page);
    await api.mockConfigEndpoint({ ...customConfig, MAX_EXPIRATION: 7200 });
    await api.mockCreateSecret({
      message: '123e4567-e89b-42d3-a456-426614174000',
    });
    await page.goto('/');
    await page.locator('textarea').fill('repeated hour');
    await page.getByRole('radio', { name: 'Custom', exact: true }).check();
    await page.keyboard.press('Escape');
    const picker = page.getByLabel('Expiration date and time', {
      exact: true,
    });
    // 01:45 EDT (05:45Z) is before the maximum, 01:30 EST (06:30Z).
    await picker.fill('2017-11-05T01:45');
    await picker.blur();
    await expect(picker).toHaveValue('2017-11-05T01:45');
    await expect(picker).toHaveAttribute('aria-invalid', 'false');
    await expect(
      page
        .getByRole('group', { name: 'Deleted automatically after' })
        .getByRole('status'),
    ).toBeEmpty();
    // The browser must not block it either.
    await page.locator('button[type="submit"]').click();
    await expect(
      page.getByRole('heading', { name: 'Secret stored securely' }),
    ).toBeVisible();
    expect(api.getLastRequest('/secret')?.payload).toMatchObject({
      expiration: 75 * 60,
    });
  });

  test('clamps to the second occurrence when that is the maximum', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2017-11-05T05:30:00Z'));
    const api = new MockAPI(page);
    await api.mockConfigEndpoint({ ...customConfig, MAX_EXPIRATION: 3600 });
    await api.mockCreateSecret({
      message: '123e4567-e89b-42d3-a456-426614174000',
    });
    await page.goto('/');
    await page.locator('textarea').fill('repeated hour');
    await page.getByRole('radio', { name: 'Custom', exact: true }).check();
    await page.keyboard.press('Escape');
    const picker = page.getByLabel('Expiration date and time', {
      exact: true,
    });
    await picker.fill('2017-11-05T03:00');
    await picker.blur();
    // The maximum is 06:30Z, shown as 01:30 EST. The earlier 01:30 EDT would
    // already have expired.
    await expect(picker).toHaveValue('2017-11-05T01:30');
    await expect(picker).toHaveAttribute('aria-invalid', 'false');
    await expect(
      page
        .getByRole('group', { name: 'Deleted automatically after' })
        .getByRole('status'),
    ).toContainText('EST');
    // Reopening Custom must keep the absolute deadline, not reparse 01:30.
    await page.getByRole('radio', { name: 'Custom', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveValue('2017-11-05T01:30');
    await expect(picker).toHaveAttribute('aria-invalid', 'false');
    // The clamped deadline can be submitted.
    await page.locator('button[type="submit"]').click();
    await expect(
      page.getByRole('heading', { name: 'Secret stored securely' }),
    ).toBeVisible();
    expect(api.getLastRequest('/secret')?.payload).toMatchObject({
      expiration: 3600,
    });
  });
});

test('does not clamp a deadline the server still accepts after the clock moves back', async ({
  page,
}) => {
  // 10:01 is below the minimum at 10:00:20, so it is kept as 10:01:20.
  await page.clock.setFixedTime(new Date('2026-10-05T10:00:20Z'));
  const api = new MockAPI(page);
  await api.mockConfigEndpoint({
    ...customConfig,
    MAX_EXPIRATION: 120,
    DEFAULT_EXPIRY: 120,
  });
  await api.mockCreateSecret({
    message: '123e4567-e89b-42d3-a456-426614174000',
  });
  await page.goto('/');
  await page.locator('textarea').fill('clock moved back');
  const picker = page.getByLabel('Expiration date and time', { exact: true });
  await picker.fill('2026-10-05T10:01');
  // At 09:59:59 the maximum is 10:01:59, so 10:01:20 is still valid.
  await page.clock.setFixedTime(new Date('2026-10-05T09:59:59Z'));
  await picker.blur();
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Secret stored securely' }),
  ).toBeVisible();
  expect(api.getLastRequest('/secret')?.payload).toMatchObject({
    expiration: 81,
  });
});

test('a held Enter does not submit after a clamp', async ({ page }) => {
  const api = new MockAPI(page);
  await api.mockConfigEndpoint(customConfig);
  await api.mockCreateSecret({
    message: '123e4567-e89b-42d3-a456-426614174000',
  });
  await page.goto('/');
  await page.locator('textarea').fill('held enter');
  await page.getByRole('radio', { name: 'Custom', exact: true }).check();
  await page.keyboard.press('Escape');
  const picker = page.getByLabel('Expiration date and time', { exact: true });
  await picker.fill(pickerDate(91 * 86400));
  await picker.focus();
  // Repeated keydowns without a keyup, as when the key is held.
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await expect(picker).toHaveValue(pickerDate(90 * 86400));
  await expect(
    page
      .getByRole('group', { name: 'Deleted automatically after' })
      .getByRole('status'),
  ).toContainText('set to the latest allowed time');
  await page.keyboard.up('Enter');
  await expect(picker).toBeVisible();
  expect(api.getLastRequest('/secret')).toBeUndefined();
  // A fresh press submits.
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('heading', { name: 'Secret stored securely' }),
  ).toBeVisible();
});

test('keeps a clamped repeated-hour deadline after Create another request', async ({
  browser,
}) => {
  const context = await browser.newContext({ timezoneId: 'America/New_York' });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date('2017-11-05T05:30:00Z'));
  const api = new MockAPI(page);
  await api.mockConfigEndpoint({ ...customConfig, MAX_EXPIRATION: 3600 });
  const expirations: number[] = [];
  await page.route('**/request', async route => {
    expirations.push(route.request().postDataJSON().expiration);
    await route.fulfill({
      json: {
        id: '123e4567-e89b-42d3-a456-426614174000',
        token: 'request-token',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
    });
  });
  await page.goto('/#/request');
  await page.getByRole('radio', { name: 'Custom', exact: true }).check();
  await page.keyboard.press('Escape');
  const picker = page.getByLabel('Expiration date and time', { exact: true });
  await picker.fill('2017-11-05T03:00');
  await picker.blur();
  await expect(picker).toHaveValue('2017-11-05T01:30');
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Request created' }),
  ).toBeVisible();
  // The form remounts the selector with the same absolute deadline.
  await page.getByRole('button', { name: 'Create another request' }).click();
  await page.getByRole('radio', { name: 'Custom', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveAttribute('aria-invalid', 'false');
  await page.locator('button[type="submit"]').click();
  await expect(
    page.getByRole('heading', { name: 'Request created' }),
  ).toBeVisible();
  expect(expirations).toEqual([3600, 3600]);
  await context.close();
});

test('does not clamp a deadline that became valid after the last timer tick', async ({
  page,
}) => {
  // The component's clock snapshot updates once a second. Move the clock past
  // a minute boundary between ticks: 11:01 is then within one hour.
  await page.clock.setFixedTime(new Date('2026-10-05T10:00:59.500Z'));
  const api = new MockAPI(page);
  await api.mockConfigEndpoint({ ...customConfig, MAX_EXPIRATION: 3600 });
  await page.goto('/');
  await page.getByRole('radio', { name: 'Custom', exact: true }).check();
  await page.keyboard.press('Escape');
  const picker = page.getByLabel('Expiration date and time', { exact: true });
  await picker.fill('2026-10-05T11:01');
  await page.clock.setFixedTime(new Date('2026-10-05T10:01:00.100Z'));
  await picker.blur();
  await expect(picker).toHaveValue('2026-10-05T11:01');
  await expect(
    page
      .getByRole('group', { name: 'Deleted automatically after' })
      .getByRole('status'),
  ).toBeEmpty();
});
