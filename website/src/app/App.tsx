import { useState } from 'react';
import CreateSecret from '@features/CreateSecret';
import { Routes, Route, HashRouter } from 'react-router-dom';
import { useConfig } from '@shared/hooks/useConfig';
import { useAuth } from '@shared/hooks/useAuth';
import Navbar from '@shared/components/Navbar';
import Prefetcher from '@features/display-secret/Prefetcher';
import StreamingUpload from '@features/StreamingUpload';
import ReadOnlyLanding from '@features/ReadOnlyLanding';
import LoginRequired from '@features/LoginRequired';
import CreateRequest from '@features/request-secret/CreateRequest';
import RequestList from '@features/request-secret/RequestList';
import RevealSecretModal, {
  type RevealedSecret,
} from '@features/request-secret/RevealSecretModal';
import { useCopy } from '@shared/hooks/useCopy';
import { downloadBlob } from '@shared/lib/download';
import ProvideSecret from '@features/request-secret/ProvideSecret';
import ReceiptList from '@features/receipts/ReceiptList';
import Help from '@features/Help';
import { useTranslation } from 'react-i18next';

const footerLink =
  'text-base-content/80 underline decoration-base-content/50 underline-offset-4 hover:text-base-content hover:decoration-base-content transition-colors duration-200';

export default function App() {
  const {
    DISABLE_UPLOAD,
    DISABLE_FEATURES,
    READ_ONLY,
    PRIVACY_NOTICE_URL,
    IMPRINT_URL,
    REQUIRE_AUTH,
    REQUIRE_AUTH_ALL,
    SECRET_REQUESTS,
    SECRET_REQUESTS_DRAINING,
    READ_RECEIPTS,
  } = useConfig();
  const { isAuthenticated, loading: authLoading } = useAuth();
  const { t } = useTranslation();

  // The route can unmount while a one-time fetch is pending. Keep every
  // collected answer here until explicitly closed, without persisting content.
  const [revealQueue, setRevealQueue] = useState<RevealedSecret[]>([]);
  const revealed = revealQueue[0];
  const secret = useCopy();

  function reveal(item: RevealedSecret) {
    setRevealQueue(queue => [...queue, item]);
  }

  const [loginUnavailable, setLoginUnavailable] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('login_error')) {
      window.history.replaceState(
        {},
        '',
        window.location.pathname + window.location.hash,
      );
      return true;
    }
    return false;
  });

  // Whether creation pages must show the login gate instead of their content.
  const needsLogin = REQUIRE_AUTH && !authLoading && !isAuthenticated;
  // With --require-auth-all, management pages are gated too.
  const needsLoginAll = REQUIRE_AUTH_ALL && needsLogin;
  // The login redirect lands on the home page, so the notice belongs there only.
  const loginAlert = loginUnavailable && (
    <div role="alert" className="alert alert-warning mb-6">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="h-6 w-6 shrink-0 stroke-current"
        fill="none"
        viewBox="0 0 24 24"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
        />
      </svg>
      <span>{t('auth.loginUnavailable')}</span>
      <button
        className="btn btn-sm btn-ghost"
        onClick={() => setLoginUnavailable(false)}
        aria-label={t('accessibility.dismiss')}
      >
        &times;
      </button>
    </div>
  );
  return (
    <div className="min-h-screen bg-base-200 flex flex-col overflow-x-hidden">
      <button
        onClick={() => {
          const main = document.getElementById('main-content');
          main?.focus({ preventScroll: true });
          main?.scrollIntoView({ block: 'start' });
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:start-4 focus:z-[100] focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-content focus:rounded-md"
      >
        {t('accessibility.skipToContent')}
      </button>
      <HashRouter>
        <Navbar />

        <div className="relative flex-1 flex flex-col">
          <div className="page-backdrop" aria-hidden="true" />
          {/* Main Content */}
          <main
            id="main-content"
            tabIndex={-1}
            className="relative mb-auto w-full max-w-4xl mx-auto px-4 py-12 sm:py-16 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <div className="card bg-base-100 border border-base-300 shadow-2xl">
              <div className="card-body p-6 sm:p-10">
                <Routes>
                  <Route
                    path="/"
                    element={
                      <>
                        {loginAlert}
                        {READ_ONLY ? (
                          <ReadOnlyLanding />
                        ) : needsLogin ? (
                          <LoginRequired />
                        ) : (
                          <CreateSecret />
                        )}
                      </>
                    }
                  />
                  {READ_ONLY ? (
                    <Route path="/upload" element={<ReadOnlyLanding />} />
                  ) : needsLogin ? (
                    <Route path="/upload" element={<LoginRequired />} />
                  ) : (
                    !DISABLE_UPLOAD && (
                      <Route path="/upload" element={<StreamingUpload />} />
                    )
                  )}
                  {(SECRET_REQUESTS || SECRET_REQUESTS_DRAINING) && (
                    <>
                      {/* An expired license blocks new requests; a link to the
                        form shows the list and its notice instead. */}
                      <Route
                        path="/request"
                        element={
                          needsLoginAll || (SECRET_REQUESTS && needsLogin) ? (
                            <LoginRequired />
                          ) : !SECRET_REQUESTS ? (
                            <RequestList onReveal={reveal} />
                          ) : (
                            <CreateRequest />
                          )
                        }
                      />
                      <Route
                        path="/requests"
                        element={
                          needsLoginAll ? (
                            <LoginRequired />
                          ) : (
                            <RequestList onReveal={reveal} />
                          )
                        }
                      />
                      <Route path="/r/:key" element={<ProvideSecret />} />
                      <Route path="/r/:key/:fp" element={<ProvideSecret />} />
                      <Route
                        path="/r/:key/:fp/:labelKey"
                        element={<ProvideSecret />}
                      />
                    </>
                  )}
                  {READ_RECEIPTS && (
                    <Route
                      path="/receipts"
                      element={
                        needsLoginAll ? <LoginRequired /> : <ReceiptList />
                      }
                    />
                  )}
                  {!DISABLE_FEATURES && !READ_ONLY && (
                    <Route path="/help" element={<Help />} />
                  )}
                  <Route
                    path="/:format/:key/:password"
                    element={<Prefetcher />}
                  />
                  <Route path="/:format/:key" element={<Prefetcher />} />
                </Routes>
              </div>
            </div>
          </main>
          {/* Footer */}
          <footer className="relative">
            <div className="max-w-5xl mx-auto px-4 py-6">
              <div className="flex flex-col items-center text-center space-y-4">
                <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                  {!DISABLE_FEATURES && !READ_ONLY && (
                    <>
                      <a href="#/help" className={footerLink}>
                        {t('header.buttonHelp')}
                      </a>
                      <span className="text-base-content/30">•</span>
                    </>
                  )}
                  {PRIVACY_NOTICE_URL && PRIVACY_NOTICE_URL.trim() && (
                    <>
                      <a
                        href={PRIVACY_NOTICE_URL}
                        className={footerLink}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t('footer.privacyNotice')}
                      </a>
                      <span className="text-base-content/30">•</span>
                    </>
                  )}
                  {IMPRINT_URL && IMPRINT_URL.trim() && (
                    <>
                      <a
                        href={IMPRINT_URL}
                        className={footerLink}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t('footer.imprint')}
                      </a>
                      <span className="text-base-content/30">•</span>
                    </>
                  )}
                  <span className="text-base-content/70">
                    &copy; 2014&ndash;{new Date().getFullYear()}{' '}
                    <a
                      href="https://yopass.se"
                      className={footerLink}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Yopass
                    </a>
                  </span>
                </div>
              </div>
            </div>
          </footer>
        </div>
        {revealed && (
          <RevealSecretModal
            key={revealed.id}
            secret={revealed.secret}
            file={revealed.file}
            undecrypted={revealed.undecrypted}
            timedOut={revealed.timedOut}
            copied={secret.isCopied(revealed.id)}
            onCopy={() => secret.copy(revealed.secret ?? '', revealed.id)}
            onDownload={() => {
              if (revealed.file) {
                downloadBlob(revealed.file.data, revealed.file.filename);
              }
            }}
            onClose={() => setRevealQueue(queue => queue.slice(1))}
          />
        )}
      </HashRouter>
    </div>
  );
}
