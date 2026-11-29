import { useEffect, useState } from 'react';
import { useTheme } from '../theme/ThemeProvider';
import { useConfig } from '../hooks/useConfig';
import { useAuth } from '../hooks/useAuth';
import SettingsMenu from './SettingsMenu';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { useResponderPage } from '../hooks/useResponderPage';
import { backendDomain, signOut } from '../lib/api';
import { countFulfilledRequests } from '../lib/requestStatus';
import { REQUESTS_CHANGED_EVENT } from '../lib/requestStore';
import { rememberLoginReturn } from '../lib/loginReturn';

export default function Navbar() {
  const {
    DISABLE_UPLOAD,
    DISABLE_FEATURES,
    READ_ONLY,
    APP_NAME,
    HIDE_APP_NAME,
    LOGO_URL,
    OIDC_ENABLED,
    SECRET_REQUESTS,
    SECRET_REQUESTS_DRAINING,
    READ_RECEIPTS,
  } = useConfig();
  const { mode } = useTheme();
  const customBranding = Boolean(LOGO_URL || APP_NAME || HIDE_APP_NAME);
  const { isAuthenticated } = useAuth();
  const { t } = useTranslation();
  const location = useLocation();
  const responderPage = useResponderPage();
  const [fulfilledCount, setFulfilledCount] = useState(0);

  // Badge with the number of requests whose secret is waiting to be
  // collected. Refreshes on navigation, whenever the local request store
  // changes, and on a slow poll for secrets provided while the tab is open.
  useEffect(() => {
    // The minimal responder header has no badge, so skip the polling there.
    if ((!SECRET_REQUESTS && !SECRET_REQUESTS_DRAINING) || responderPage)
      return;
    let cancelled = false;
    async function refresh() {
      const count = await countFulfilledRequests();
      if (!cancelled) setFulfilledCount(count);
    }
    refresh();
    window.addEventListener(REQUESTS_CHANGED_EVENT, refresh);
    const interval = setInterval(refresh, 30000);
    return () => {
      cancelled = true;
      window.removeEventListener(REQUESTS_CHANGED_EVENT, refresh);
      clearInterval(interval);
    };
  }, [
    SECRET_REQUESTS,
    SECRET_REQUESTS_DRAINING,
    responderPage,
    location.pathname,
  ]);

  const logo = (
    <a
      className="flex items-center text-lg font-bold tracking-tight text-base-content hover:text-primary transition-colors duration-200 px-2 py-1 rounded-field hover:bg-base-200 min-w-0"
      href="/"
    >
      {customBranding ? (
        <>
          <img
            src={LOGO_URL ?? '/yopass.svg'}
            alt={APP_NAME ?? 'Yopass'}
            className={`h-8 w-auto max-w-16 object-contain shrink-0${HIDE_APP_NAME ? '' : ' me-2 sm:me-3'}`}
          />
          {!HIDE_APP_NAME && (
            <span className="truncate">{APP_NAME ?? t('header.appName')}</span>
          )}
        </>
      ) : (
        <img
          src={mode === 'dark' ? '/yopass-full-dark.svg' : '/yopass-full.svg'}
          alt="Yopass"
          width={138}
          height={28}
          className="h-6 w-auto sm:h-7 shrink-0"
        />
      )}
    </a>
  );

  // The responder page of a secret request gets a minimal header: branding
  // and the settings menu (language, theme), no navigation links.
  if (responderPage) {
    return (
      <header className="sticky top-0 z-50 bg-base-100/80 backdrop-blur-lg border-b border-base-300">
        <div className="max-w-5xl mx-auto px-4">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center min-w-0">{logo}</div>
            <div className="shrink-0">
              <SettingsMenu />
            </div>
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-50 bg-base-100/80 backdrop-blur-lg border-b border-base-300">
      <div className="max-w-5xl mx-auto px-4">
        <div className="flex items-center justify-between h-16">
          <div className="flex items-center min-w-0">{logo}</div>
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {!READ_ONLY &&
              (!DISABLE_UPLOAD && location.pathname === '/upload' ? (
                <a
                  className="flex items-center gap-2 px-2 sm:px-3 py-2 text-sm font-medium text-base-content/70 hover:text-base-content hover:bg-base-200 rounded-field transition-all duration-200"
                  href="#/"
                  title={t('header.buttonText')}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={1.5}
                    stroke="currentColor"
                    className="w-5 h-5"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M21.75 6.75v10.5a2.25 2.25 0 0 1-2.25 2.25h-15a2.25 2.25 0 0 1-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25m19.5 0v.243a2.25 2.25 0 0 1-1.07 1.916l-7.5 4.615a2.25 2.25 0 0 1-2.36 0L3.32 8.91a2.25 2.25 0 0 1-1.07-1.916V6.75"
                    />
                  </svg>
                  <span className="hidden sm:inline">
                    {t('header.buttonText')}
                  </span>
                </a>
              ) : (
                !DISABLE_UPLOAD && (
                  <a
                    className="flex items-center gap-2 px-2 sm:px-3 py-2 text-sm font-medium text-base-content/70 hover:text-base-content hover:bg-base-200 rounded-field transition-all duration-200"
                    href="#/upload"
                    title={t('header.buttonUpload')}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth={1.5}
                      stroke="currentColor"
                      className="w-5 h-5"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5"
                      />
                    </svg>
                    <span className="hidden sm:inline">
                      {t('header.buttonUpload')}
                    </span>
                  </a>
                )
              ))}

            {(SECRET_REQUESTS || SECRET_REQUESTS_DRAINING) && (
              <a
                className={`flex items-center gap-2 px-2 sm:px-3 py-2 text-sm font-medium rounded-field transition-all duration-200 ${
                  location.pathname.startsWith('/request')
                    ? 'text-base-content bg-base-200'
                    : 'text-base-content/70 hover:text-base-content hover:bg-base-200'
                }`}
                href="#/requests"
                title={t('header.buttonRequests')}
              >
                <span className="indicator">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={1.5}
                    stroke="currentColor"
                    className="w-5 h-5"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z"
                    />
                  </svg>
                  {fulfilledCount > 0 && (
                    <span
                      data-testid="requests-badge"
                      className="indicator-item badge badge-error badge-xs px-1.5 font-bold text-error-content"
                      aria-label={t('header.requestsWithCount', {
                        count: fulfilledCount,
                      })}
                    >
                      {fulfilledCount > 9 ? '9+' : fulfilledCount}
                    </span>
                  )}
                </span>
                <span className="hidden sm:inline">
                  {t('header.buttonRequests')}
                </span>
              </a>
            )}

            {READ_RECEIPTS && (
              <a
                className={`flex items-center gap-2 px-2 sm:px-3 py-2 text-sm font-medium rounded-field transition-all duration-200 ${
                  location.pathname.startsWith('/receipts')
                    ? 'text-base-content bg-base-200'
                    : 'text-base-content/70 hover:text-base-content hover:bg-base-200'
                }`}
                href="#/receipts"
                title={t('header.buttonReceipts')}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  className="w-5 h-5"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z"
                  />
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
                  />
                </svg>
                <span className="hidden sm:inline">
                  {t('header.buttonReceipts')}
                </span>
              </a>
            )}

            {!DISABLE_FEATURES && !READ_ONLY && (
              <a
                className={`flex items-center gap-2 px-2 sm:px-3 py-2 text-sm font-medium rounded-field transition-all duration-200 ${
                  location.pathname === '/help'
                    ? 'text-base-content bg-base-200'
                    : 'text-base-content/70 hover:text-base-content hover:bg-base-200'
                }`}
                href="#/help"
                title={t('header.buttonHelp')}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  className="w-5 h-5"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 5.25h.008v.008H12v-.008Z"
                  />
                </svg>
                <span className="hidden sm:inline">
                  {t('header.buttonHelp')}
                </span>
              </a>
            )}

            {OIDC_ENABLED &&
              (isAuthenticated ? (
                <button
                  type="button"
                  onClick={signOut}
                  className="flex items-center gap-2 px-2 sm:px-3 py-2 text-sm font-medium text-base-content/70 hover:text-base-content hover:bg-base-200 rounded-field transition-all duration-200"
                  title={t('auth.logout')}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={1.5}
                    stroke="currentColor"
                    className="w-5 h-5 rtl:-scale-x-100"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15M12 9l-3 3m0 0 3 3m-3-3h12.75"
                    />
                  </svg>
                  <span className="hidden sm:inline">{t('auth.logout')}</span>
                </button>
              ) : (
                <a
                  href={`${backendDomain}/auth/login`}
                  onClick={rememberLoginReturn}
                  className="flex items-center gap-2 px-2 sm:px-3 py-2 text-sm font-medium text-base-content/70 hover:text-base-content hover:bg-base-200 rounded-field transition-all duration-200"
                  title={t('auth.login')}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={1.5}
                    stroke="currentColor"
                    className="w-5 h-5 rtl:-scale-x-100"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15M12 15l3-3m0 0-3-3m3 3H3.75"
                    />
                  </svg>
                  <span className="hidden sm:inline">{t('auth.login')}</span>
                </a>
              ))}

            <SettingsMenu />
          </div>
        </div>
      </div>
    </header>
  );
}
