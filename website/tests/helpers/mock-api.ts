import { Page } from '@playwright/test';

export interface MockSecretResponse {
  message: string;
  key?: string;
  one_time?: boolean;
  expiration?: number;
  receipt_token?: string;
}

export interface MockReceiptResponse {
  state: 'pending' | 'viewed';
  one_time?: boolean;
  created_at?: number;
  viewed_at?: number;
  expires_at?: number;
}

export interface MockFileResponse {
  message: string;
  key?: string;
  one_time?: boolean;
  expiration?: number;
  receipt_token?: string;
}

export class MockAPI {
  private capturedRequests: Array<{
    url: string;
    method: string;
    payload: unknown;
  }> = [];

  constructor(private page: Page) {}

  async mockCreateSecret(response: MockSecretResponse, status: number = 200) {
    await this.page.route('**/secret', async route => {
      const headers = {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'Content-Type',
      };

      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 200,
          headers,
          body: '',
        });
        return;
      }

      // Capture the request payload for validation
      if (route.request().method() === 'POST') {
        try {
          const payload = JSON.parse(route.request().postData() || '{}');
          this.capturedRequests.push({
            url: route.request().url(),
            method: route.request().method(),
            payload,
          });
        } catch {
          // Handle non-JSON payloads
        }
      }

      await route.fulfill({
        status,
        headers,
        json: response,
      });
    });
  }

  async mockUploadFile(response: MockFileResponse, status: number = 200) {
    await this.page.route('**/create/file', async route => {
      const headers = {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'POST, GET, DELETE, OPTIONS',
        'access-control-allow-headers':
          'Content-Type, X-Yopass-Expiration, X-Yopass-OneTime, X-Yopass-Filename',
        'access-control-expose-headers': 'X-Yopass-Filename, Content-Length',
      };

      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 200,
          headers,
          body: '',
        });
        return;
      }

      // Capture the request headers for validation
      if (route.request().method() === 'POST') {
        const reqHeaders = route.request().headers();
        this.capturedRequests.push({
          url: route.request().url(),
          method: route.request().method(),
          payload: {
            expiration: parseInt(reqHeaders['x-yopass-expiration'] || '0'),
            oneTime: reqHeaders['x-yopass-onetime'] === 'true',
            receipt: reqHeaders['x-yopass-receipt'] === 'true',
            filename: reqHeaders['x-yopass-filename'] || '',
            contentType: reqHeaders['content-type'] || '',
          },
        });
      }

      await route.fulfill({
        status,
        headers,
        json: response,
      });
    });
  }

  async mockGetSecret(
    secretId: string,
    response: Record<string, unknown>,
    status: number = 200,
  ) {
    await this.page.route(`**/secret/${secretId}`, async route => {
      const headers = {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'Content-Type',
      };

      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 200,
          headers,
          body: '',
        });
        return;
      }

      await route.fulfill({
        status,
        headers,
        json: response,
      });
    });
  }

  async mockGetFile(
    fileId: string,
    response: Record<string, unknown>,
    status: number = 200,
  ) {
    await this.page.route(`**/file/${fileId}`, async route => {
      const headers = {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'Content-Type',
      };

      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 200,
          headers,
          body: '',
        });
        return;
      }

      await route.fulfill({
        status,
        headers,
        json: response,
      });
    });
  }

  async mockDeleteSecret(secretId: string, status: number = 200) {
    await this.page.route(`**/secret/${secretId}`, async route => {
      if (route.request().method() === 'DELETE') {
        await route.fulfill({
          status,
          headers: {
            'content-type': 'application/json',
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
            'access-control-allow-headers': 'Content-Type',
          },
          json: { message: 'Secret deleted' },
        });
      } else {
        await route.continue();
      }
    });
  }

  async mockConfigEndpoint(config?: {
    DISABLE_UPLOAD?: boolean;
    READ_ONLY?: boolean;
    DISABLE_FEATURES?: boolean;
    DISABLE_ONE_CLICK_LINK?: boolean;
    PREFETCH_SECRET?: boolean;
    NO_LANGUAGE_SWITCHER?: boolean;
    NO_THEME_SWITCHER?: boolean;
    FORCE_ONETIME_SECRETS?: boolean;
    FORCE_GENERATED_KEY?: boolean;
    DEFAULT_ONETIME_SECRETS?: boolean;
    DEFAULT_READ_RECEIPT?: boolean;
    FORCE_EXPIRATION?: number;
    SECRET_REQUESTS?: boolean;
    SECRET_REQUESTS_DRAINING?: boolean;
    READ_RECEIPTS?: boolean;
    EMAIL_NOTIFICATIONS?: boolean;
    OIDC_ENABLED?: boolean;
    DEFAULT_EXPIRY?: number;
    MAX_FILE_SIZE?: string;
    MAX_REQUEST_FILE_SIZE?: string;
    MAX_REQUEST_NOTE_LENGTH?: number;
    THEME_LIGHT?: string;
    THEME_DARK?: string;
    THEME_CUSTOM_LIGHT?: Record<string, string>;
    THEME_CUSTOM_DARK?: Record<string, string>;
    APP_NAME?: string;
    PUBLIC_URL?: string;
    ARGON2?: boolean;
  }) {
    const defaultConfig = {
      DISABLE_UPLOAD: false,
      READ_ONLY: false,
      DISABLE_FEATURES: false,
      PREFETCH_SECRET: true,
      NO_LANGUAGE_SWITCHER: false,
      NO_THEME_SWITCHER: false,
      FORCE_ONETIME_SECRETS: false,
      FORCE_GENERATED_KEY: false,
      DEFAULT_EXPIRY: 3600,
      MAX_FILE_SIZE: '1MB',
      MAX_REQUEST_FILE_SIZE: '512KB',
      THEME_LIGHT: 'emerald',
      THEME_DARK: 'dim',
      ...config,
    };

    await this.page.route('**/config', async route => {
      const headers = {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type',
      };

      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 200,
          headers,
          body: '',
        });
        return;
      }

      await route.fulfill({
        status: 200,
        headers,
        json: defaultConfig,
      });
    });
  }

  /**
   * Mocks the read receipt endpoint. The response is read through a provider
   * function so tests can flip the state from pending to viewed while the
   * result page is polling. The receipt token header of each request is
   * captured for validation.
   */
  async mockSecretReceipt(
    secretId: string,
    getResponse: () => { status: number; json: MockReceiptResponse },
  ) {
    await this.page.route(`**/secret/${secretId}/receipt`, async route => {
      const headers = {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'Content-Type, X-Yopass-Receipt-Token',
      };

      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 200, headers, body: '' });
        return;
      }

      this.capturedRequests.push({
        url: route.request().url(),
        method: route.request().method(),
        payload: {
          receiptToken: route.request().headers()['x-yopass-receipt-token'],
        },
      });

      const response = getResponse();
      await route.fulfill({
        status: response.status,
        headers,
        json: response.json,
      });
    });
  }

  async clearAllMocks() {
    await this.page.unrouteAll();
    this.capturedRequests = [];
  }

  getLastRequest(
    url?: string,
  ): { url: string; method: string; payload: unknown } | undefined {
    if (url) {
      // Find the last request matching the URL pattern
      for (let i = this.capturedRequests.length - 1; i >= 0; i--) {
        if (this.capturedRequests[i].url.includes(url)) {
          return this.capturedRequests[i];
        }
      }
      return undefined;
    }
    return this.capturedRequests[this.capturedRequests.length - 1];
  }

  getAllRequests(): Array<{ url: string; method: string; payload: unknown }> {
    return [...this.capturedRequests];
  }

  getRequestsByUrl(
    url: string,
  ): Array<{ url: string; method: string; payload: unknown }> {
    return this.capturedRequests.filter(req => req.url.includes(url));
  }
}
