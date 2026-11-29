import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { defaultConfig, type Config } from '@shared/lib/config';
import ErrorPage from './ErrorPage';

const state = vi.hoisted(() => ({
  config: {} as Config,
  isAuthenticated: false,
}));
vi.mock('@shared/hooks/useConfig', () => ({ useConfig: () => state.config }));
vi.mock('@shared/hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: state.isAuthenticated }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

async function hasCreateButton(
  config: Partial<Config>,
  isAuthenticated: boolean,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.config = { ...defaultConfig, ...config };
  state.isAuthenticated = isAuthenticated;
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ErrorPage />
      </MemoryRouter>,
    ),
  );
  const shown = container.querySelector('a[href="/"]') !== null;
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  return shown;
}

it('offers creation only to someone who can create', async () => {
  expect(await hasCreateButton({}, false)).toBe(true);
  expect(await hasCreateButton({ REQUIRE_AUTH: true }, true)).toBe(true);
  expect(await hasCreateButton({ REQUIRE_AUTH: true }, false)).toBe(false);
  expect(await hasCreateButton({ READ_ONLY: true }, true)).toBe(false);
});
