import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultConfig, type Config } from '../lib/config';
import { ThemeProvider } from '../theme/ThemeProvider';
import Navbar from './Navbar';

const state = vi.hoisted(() => ({
  config: {} as Config,
  isAuthenticated: false,
}));
vi.mock('../hooks/useConfig', () => ({ useConfig: () => state.config }));
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: state.isAuthenticated }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key === 'header.appName' ? 'Yopass' : key),
  }),
}));
vi.mock('./SettingsMenu', () => ({ default: () => null }));

let root: Root;
let container: HTMLDivElement;
let originalTitle: string;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.config = { ...defaultConfig };
  state.isAuthenticated = false;
  originalTitle = document.title;
  document.title = 'Yopass';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.title = originalTitle;
  vi.unstubAllGlobals();
});

async function render(path = '/') {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <ThemeProvider>
          <Navbar />
        </ThemeProvider>
      </MemoryRouter>,
    );
  });
  return container.querySelector<HTMLAnchorElement>('a[href="/"]')!;
}

it.each([undefined, 'Acme Secrets'])(
  'hides the name with a custom logo and keeps the tab title (%s)',
  async appName => {
    state.config = {
      ...defaultConfig,
      LOGO_URL: '/custom.svg',
      APP_NAME: appName,
      HIDE_APP_NAME: true,
    };
    const brand = await render();
    expect(brand.textContent).toBe('');
    expect(brand.querySelector('span')).toBeNull();
    const image = brand.querySelector('img')!;
    expect(image.getAttribute('src')).toBe('/custom.svg');
    expect(image.alt).toBe(appName ?? 'Yopass');
    expect(image.className).not.toContain('mr-');
    expect(document.title).toBe(appName ?? 'Yopass');
  },
);

it('uses the default icon without its wordmark when the name is hidden', async () => {
  state.config.HIDE_APP_NAME = true;
  const brand = await render();
  expect(brand.textContent).toBe('');
  expect(brand.querySelector('img')!.getAttribute('src')).toBe('/yopass.svg');
  expect(brand.querySelector('img')!.alt).toBe('Yopass');
  expect(document.title).toBe('Yopass');
});

it.each([undefined, 'Acme Secrets'])(
  'shows the name beside a custom logo by default (%s)',
  async appName => {
    state.config.LOGO_URL = '/custom.svg';
    state.config.APP_NAME = appName;
    const brand = await render();
    expect(brand.textContent).toBe(appName ?? 'Yopass');
    expect(brand.querySelector('img')!.getAttribute('src')).toBe('/custom.svg');
  },
);

it('keeps the default wordmark when no branding options are set', async () => {
  localStorage.setItem('themeMode', 'light');
  const brand = await render();
  expect(brand.querySelector('img')!.getAttribute('src')).toBe(
    '/yopass-full.svg',
  );
});

it('keeps existing requests accessible while an expired license drains', async () => {
  state.config.SECRET_REQUESTS = false;
  state.config.SECRET_REQUESTS_DRAINING = true;
  await render();
  expect(container.querySelector('a[href="#/requests"]')).not.toBeNull();
});

it('signs out with a credentialed fetch, not a form', async () => {
  state.config.OIDC_ENABLED = true;
  state.isAuthenticated = true;
  const fetchMock = vi.fn().mockResolvedValue(new Response(null));
  vi.stubGlobal('fetch', fetchMock);
  await render();
  expect(container.querySelector('form')).toBeNull();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[title="auth.logout"]')!
      .click(),
  );
  expect(fetchMock).toHaveBeenCalledWith('/auth/logout', {
    method: 'POST',
    credentials: 'include',
    redirect: 'manual',
  });
});

it.each([
  ['https://idp.example.com/logout?client_id=c', true, true],
  // A session still open here must not be hidden behind the provider's page.
  ['https://idp.example.com/logout?client_id=c', false, false],
  ['javascript:alert(1)', true, false],
])(
  "goes on to the identity provider's logout page only after signing out (%s, %s)",
  async (logoutUrl, signedOut, toProvider) => {
    state.config.OIDC_ENABLED = true;
    state.config.OIDC_LOGOUT_URL = logoutUrl;
    state.isAuthenticated = true;
    const response = new Response(null, { status: signedOut ? 200 : 403 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await render();
    const location = { href: '' };
    vi.stubGlobal('location', location);
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[title="auth.logout"]')!
        .click(),
    );
    expect(location.href).toBe(toProvider ? logoutUrl : '/');
  },
);

it("prefers the logout page the server's sign-out answers with", async () => {
  state.config.OIDC_ENABLED = true;
  state.config.OIDC_LOGOUT_URL = 'https://idp.example.com/logout?client_id=c';
  state.isAuthenticated = true;
  const withHint = `${state.config.OIDC_LOGOUT_URL}&id_token_hint=a.b.c`;
  const response = Response.json({ logout_url: withHint });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  await render();
  const location = { href: '' };
  vi.stubGlobal('location', location);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[title="auth.logout"]')!
      .click(),
  );
  expect(location.href).toBe(withHint);
});

it.each(['/s/key', '/f/key/password'])(
  'drops navigation on a received secret (%s)',
  async path => {
    state.config.SECRET_REQUESTS = true;
    await render(path);
    expect(container.querySelector('a[href="/"]')).not.toBeNull();
    expect(container.querySelector('a[href="#/upload"]')).toBeNull();
    expect(container.querySelector('a[href="#/requests"]')).toBeNull();
  },
);

it('keeps navigation on single-segment pages', async () => {
  await render('/upload');
  expect(container.querySelector('a[href="#/"]')).not.toBeNull();
});
