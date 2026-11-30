import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { ExpirationSelector } from '@shared/components/ExpirationSelector';
import {
  expirationForSubmission,
  initialExpiration,
  validExpiration,
} from '@shared/lib/expiration';
import { useConfig } from '@shared/hooks/useConfig';
import { useAuth } from '@shared/hooks/useAuth';
import { useCopy } from '@shared/hooks/useCopy';
import { encryptMessage, generateRequestKeyPair } from '@shared/lib/crypto';
import { randomString } from '@shared/lib/random';
import { createSecretRequest } from '@shared/lib/api';
import { MAX_LABEL_LENGTH, saveStoredRequest } from '@shared/lib/requestStore';
import {
  CheckCircleIcon,
  CopyIcon,
  LockIcon,
  QrCodeIcon,
} from '@shared/components/icons';
import { requestLink, shortFingerprint } from './requestLink';
import { formatDateTime } from '@shared/lib/dateFormat';
import { useDateFormat } from '@shared/hooks/useDateFormat';

interface CreatedRequest {
  id: string;
  fingerprint: string;
  labelKey?: string;
  expiresAt: number;
}

export default function CreateRequest() {
  const { t } = useTranslation();
  const config = useConfig();
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (noteOpen) noteRef.current?.focus();
  }, [noteOpen]);
  const { isAuthenticated } = useAuth();
  const canEmailNotify = config.EMAIL_NOTIFICATIONS && isAuthenticated;
  const [emailNotify, setEmailNotify] = useState(false);
  const maxNoteLength = config.MAX_REQUEST_NOTE_LENGTH;
  // Counted like the server: trimmed, in code points (not UTF-16 units, which
  // is what textarea maxLength would count). Over the limit, the counter turns
  // red and submit is disabled instead of cutting off what was typed.
  const noteLength = Array.from(note.trim()).length;
  const noteTooLong = Boolean(maxNoteLength && noteLength > maxNoteLength);
  const [expiration, setExpiration] = useState(initialExpiration(config));
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreatedRequest | null>(null);
  const { copy, isCopied } = useCopy();
  const [showQr, setShowQr] = useState(false);
  const [dateFormat] = useDateFormat();

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!validExpiration(expiration, config)) {
      setError(
        t('expiration.invalid', {
          min: config.MIN_EXPIRATION + 's',
          max: config.MAX_EXPIRATION + 's',
        }),
      );
      return;
    }
    setSubmitting(true);
    try {
      const keyPair = await generateRequestKeyPair();
      const ttl = expirationForSubmission(expiration, config);
      if (ttl === undefined) {
        setError(
          t('expiration.invalid', {
            min: config.MIN_EXPIRATION + 's',
            max: config.MAX_EXPIRATION + 's',
          }),
        );
        return;
      }
      // The server stores only ciphertext of the label and note. One key
      // covers both and travels in the link fragment, which it never sees.
      const labelText = label.trim();
      const noteText = (maxNoteLength && note.trim()) || '';
      // Every link gets a key, also with nothing to encrypt: without one the
      // responder would be shown any plain text the server returned.
      const labelKey = randomString();
      async function seal(text: string) {
        if (!text) return undefined;
        return (await encryptMessage(text, labelKey, config.ARGON2)) as string;
      }
      const { data, message } = await createSecretRequest(
        {
          public_key: keyPair.publicKey,
          label: await seal(labelText),
          note: await seal(noteText),
          expiration: ttl,
          notify: (canEmailNotify && emailNotify) || undefined,
        },
        config.OIDC_ENABLED,
      );
      if (!data) {
        setError(message || t('request.errorCreateFailed'));
        return;
      }
      saveStoredRequest({
        id: data.id,
        label: labelText || undefined,
        labelKey,
        privateKey: keyPair.privateKey,
        publicKey: keyPair.publicKey,
        fingerprint: keyPair.fingerprint,
        token: data.token,
        createdAt: Math.floor(Date.now() / 1000),
        expiresAt: data.expires_at,
      });
      setCreated({
        id: data.id,
        fingerprint: keyPair.fingerprint,
        labelKey,
        expiresAt: data.expires_at,
      });
    } catch {
      setError(t('request.errorCreateFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  if (created) {
    const link = requestLink(
      config.PUBLIC_URL,
      created.id,
      shortFingerprint(created.fingerprint),
      created.labelKey,
    );
    const steps = [
      {
        title: t('request.resultStep1Title'),
        text: t('request.resultStep1Text'),
        expiry: t('request.expiresAt', {
          date: formatDateTime(created.expiresAt, dateFormat),
        }),
      },
      {
        title: t('request.resultStep2Title'),
        text: t('request.resultStep2Text'),
      },
      {
        title: t('request.resultStep3Title'),
        text: t('request.resultStep3Text'),
      },
    ];
    return (
      <>
        <div className="flex items-center gap-3 mb-2">
          <CheckCircleIcon className="h-7 w-7 text-success animate-result-icon" />
          <h2 className="text-2xl font-medium tracking-tight animate-result-enter">
            {t('request.resultTitle')}
          </h2>
        </div>
        <p
          className="mb-6 text-base animate-result-enter"
          style={{ animationDelay: '50ms' }}
        >
          {t('request.resultSubtitle')}
        </p>
        <div
          className="mb-8 animate-result-enter"
          style={{ animationDelay: '120ms' }}
        >
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-2 bg-base-200/50 border border-base-300 rounded-lg">
            {/* Links stay LTR in every language; only the page around them flips. */}
            <div dir="ltr" className="flex-1 min-w-0 px-2 py-1">
              <code className="text-sm font-mono break-all leading-relaxed">
                {link}
              </code>
            </div>
            <div className="flex gap-2 shrink-0">
              <button
                type="button"
                className="btn btn-square btn-outline border-base-300 bg-base-100"
                aria-label={
                  showQr ? t('secret.hideQrCode') : t('secret.showQrCode')
                }
                aria-expanded={showQr}
                onClick={() => setShowQr(!showQr)}
              >
                <QrCodeIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                className={`btn flex-1 sm:flex-none font-medium transition-all duration-200 ${isCopied() ? 'btn-success' : 'btn-primary'}`}
                onClick={() => copy(link)}
              >
                <CopyIcon className="h-5 w-5" />
                {isCopied() ? t('common.copied') : t('request.buttonCopyLink')}
              </button>
            </div>
          </div>
          {showQr && (
            <div className="flex justify-center mt-3 p-4 bg-white rounded-lg w-fit mx-auto">
              <QRCodeSVG value={link} size={180} />
            </div>
          )}
        </div>
        <h3 className="text-sm font-semibold text-base-content/70 mb-3">
          {t('request.resultNextTitle')}
        </h3>
        {/* role="list": Safari drops list semantics once list-style is none. */}
        <ol role="list" className="grid gap-5 sm:grid-cols-3 mb-6">
          {steps.map((step, i) => (
            <li key={step.title}>
              <div className="flex items-center gap-2 mb-1">
                <span
                  aria-hidden="true"
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${i === 0 ? 'bg-primary text-primary-content' : 'bg-base-300 text-base-content'}`}
                >
                  {i + 1}
                </span>
                <span className="font-semibold">{step.title}</span>
              </div>
              <p className="text-sm text-base-content/70">{step.text}</p>
              {step.expiry && (
                <p className="text-sm text-base-content/70">{step.expiry}</p>
              )}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-3 pt-6 border-t border-base-300">
          <a href="#/requests" className="btn btn-outline px-6 font-medium">
            {t('request.buttonGoToList')}
          </a>
          <button
            className="btn btn-ghost px-6 font-medium"
            onClick={() => {
              setCreated(null);
              setLabel('');
              setNote('');
              setNoteOpen(false);
              setShowQr(false);
            }}
          >
            {t('request.buttonCreateAnother')}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <h2 className="text-3xl font-medium tracking-tight mb-2">
        {t('request.createTitle')}
      </h2>
      <p className="text-base text-base-content/70 mb-6">
        {t('request.createSubtitle')}
      </p>
      <form onSubmit={onSubmit}>
        {error && (
          <div
            role="alert"
            className="alert alert-error mb-4 animate-alert-enter"
          >
            <span>{error}</span>
          </div>
        )}
        <div className="p-4 bg-base-200/50 border border-base-300 rounded-lg">
          <p
            id="request-fields-notice"
            className="flex items-start gap-2 text-sm text-base-content/80"
          >
            <LockIcon className="w-5 h-5 shrink-0" />
            <span>
              {maxNoteLength
                ? t('request.fieldsNotice')
                : t('request.inputLabelHint')}
            </span>
          </p>
          <div className="form-control mt-2">
            <label className="label" htmlFor="request-label">
              <span className="label-text">{t('request.inputLabelLabel')}</span>
            </label>
            <input
              id="request-label"
              dir="ltr"
              type="text"
              maxLength={MAX_LABEL_LENGTH}
              className="content-input input input-bordered w-full text-base focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 bg-base-100"
              value={label}
              onChange={e => setLabel(e.target.value)}
              placeholder={t('request.inputLabelPlaceholder')}
              aria-describedby="request-fields-notice"
            />
          </div>
          {maxNoteLength ? (
            <>
              {!noteOpen && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-primary mt-3 px-1 lg:hidden"
                  onClick={() => setNoteOpen(true)}
                >
                  <span aria-hidden="true">+</span>
                  {t('request.buttonAddNote')}
                </button>
              )}
              {/* Collapsed on small screens to keep the form short; always open on large ones. */}
              <div
                className={`form-control mt-4 ${noteOpen ? '' : 'hidden lg:block'}`}
              >
                <label className="label" htmlFor="request-note">
                  <span className="label-text">
                    {t('request.inputNoteLabel')}
                  </span>
                </label>
                <textarea
                  id="request-note"
                  ref={noteRef}
                  dir="ltr"
                  rows={3}
                  className="content-input textarea textarea-bordered w-full text-base focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 bg-base-100"
                  value={note}
                  onChange={e => {
                    setNote(e.target.value);
                    // Keeps a note typed on a large screen open after shrinking, even once emptied.
                    setNoteOpen(true);
                  }}
                  placeholder={t('request.inputNotePlaceholder')}
                  aria-describedby="request-fields-notice request-note-count"
                  aria-invalid={noteTooLong}
                />
                <div
                  id="request-note-count"
                  data-testid="request-note-count"
                  className={`text-end text-xs mt-2 tabular-nums${noteTooLong ? ' text-error font-semibold' : ' text-base-content/60'}`}
                >
                  {noteLength}/{maxNoteLength}
                </div>
              </div>
            </>
          ) : null}
        </div>
        <ExpirationSelector value={expiration} onChange={setExpiration} />
        {canEmailNotify && (
          <label className="cursor-pointer flex items-center space-x-3 p-2 mt-6 rounded-field hover:bg-base-200 transition-colors">
            <input
              type="checkbox"
              className="checkbox checkbox-primary"
              checked={emailNotify}
              onChange={() => setEmailNotify(!emailNotify)}
            />
            <span className="label-text font-medium">
              {t('request.inputEmailNotifyLabel')}
            </span>
          </label>
        )}
        <div className="form-control mt-8">
          <button
            className="btn btn-primary w-full h-12 text-base font-semibold transition-all duration-200"
            type="submit"
            disabled={submitting || noteTooLong}
          >
            {submitting && <span className="loading loading-spinner" />}
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-6 w-6 me-2"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M21.75 9v.906a2.25 2.25 0 0 1-1.183 1.981l-6.478 3.488M2.25 9v.906a2.25 2.25 0 0 0 1.183 1.981l6.478 3.488m8.839 2.51-4.66-2.51m0 0-1.023-.55a2.25 2.25 0 0 0-2.134 0l-1.022.55m0 0-4.661 2.51m16.5 1.615a2.25 2.25 0 0 1-2.25 2.25h-15a2.25 2.25 0 0 1-2.25-2.25V6.75A2.25 2.25 0 0 1 4.5 4.5h15a2.25 2.25 0 0 1 2.25 2.25v10.5Z"
              />
            </svg>
            {t('request.buttonCreate')}
          </button>
        </div>
      </form>
    </>
  );
}
