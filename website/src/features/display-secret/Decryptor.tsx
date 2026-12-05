import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { useParams } from 'react-router-dom';
import { useAsync } from 'react-use';
import { decryptMessage } from '@shared/lib/crypto';
import { DecryptionTimeoutError } from '@shared/lib/decryptInWorker';
import { downloadBlob } from '@shared/lib/download';
import { useCopy } from '@shared/hooks/useCopy';
import DecryptingSpinner from '@shared/components/DecryptingSpinner';
import {
  CopyIcon,
  DownloadIcon,
  QrCodeIcon,
  UnlockIcon,
} from '@shared/components/icons';
import EnterDecryptionKey from './EnterDecryptionKey';
import FileDownloadedCard from './FileDownloadedCard';
import { safeFilename } from '@shared/lib/safeFilename';
import ShownText from '@shared/components/ShownText';
import { isTruncated } from '@shared/lib/shownText';

// Secrets longer than this render no QR code option; the dense codes are
// unreadable and many encoders reject them.
const maxQRCodeLength = 500;

export default function Decryptor({
  secret,
  initialPassword,
}: {
  secret: string;
  initialPassword: string;
}) {
  const { t } = useTranslation();
  const { format } = useParams();
  const [password, setPassword] = useState(initialPassword);
  const [attempt, setAttempt] = useState(0);
  const [failedAttempt, setFailedAttempt] = useState(0);
  const [showQR, setShowQR] = useState(false);
  const { copy, isCopied } = useCopy();

  const { loading, error, value } = useAsync(async () => {
    if (!password) {
      return;
    }
    const message = await decryptMessage(
      secret,
      password,
      format === 'f' ? 'binary' : 'utf8',
    ).catch(error => {
      // Replay feedback only once this attempt has actually failed.
      setFailedAttempt(attempt + 1);
      throw error;
    });

    if (format === 'f') {
      return {
        isFile: true as const,
        data: new Uint8Array(message.data as Uint8Array),
        filename: safeFilename(message.filename),
      };
    }

    return { isFile: false as const, data: message.data as string };
  }, [password, secret, format, attempt]);

  // Automatically download file when decrypted
  useEffect(() => {
    if (value?.isFile) downloadBlob(value.data, value.filename);
  }, [value]);

  if (loading) {
    return <DecryptingSpinner />;
  }

  const timedOut = error instanceof DecryptionTimeoutError;
  if (error || !value) {
    return (
      <EnterDecryptionKey
        key={failedAttempt}
        setPassword={nextPassword => {
          setPassword(nextPassword);
          setAttempt(current => current + 1);
        }}
        errorMessage={Boolean(error) && !timedOut}
        timedOut={timedOut}
      />
    );
  }

  // Show different UI for files vs text secrets
  if (value.isFile) {
    return (
      <>
        <FileDownloadedCard filename={value.filename} />
        <button
          className="btn btn-primary flex items-center gap-2 min-w-[200px]"
          onClick={() => downloadBlob(value.data, value.filename)}
          aria-label={t('secret.buttonDownloadFile')}
        >
          <DownloadIcon className="h-6 w-6" />
          {t('secret.buttonDownloadFile')}
        </button>
      </>
    );
  }

  const text = value.data;
  const tooLongForQRCode = text.length > maxQRCodeLength;
  return (
    <>
      <div className="flex items-center mb-2">
        <UnlockIcon className="h-8 w-8 text-success me-2 animate-result-icon" />
        <h2 className="text-3xl font-medium tracking-tight animate-result-enter">
          {t('secret.titleMessage')}
        </h2>
      </div>
      <p
        className="mb-6 text-base-content/70 animate-result-enter"
        style={{ animationDelay: '50ms' }}
      >
        {t('secret.subtitleMessage')}
      </p>
      {isTruncated(text) && (
        <div className="alert alert-warning mb-4 text-sm" role="alert">
          {t('common.textTruncated', {
            button: t('secret.buttonCopyToClipboard'),
          })}
        </div>
      )}
      <div
        dir="ltr"
        data-testid="decrypted-secret"
        className="mb-8 bg-base-200/70 border border-base-300 rounded-lg p-6 text-base font-mono whitespace-pre-wrap min-h-[120px] text-base-content break-words animate-result-enter"
        style={{ animationDelay: '120ms' }}
      >
        <ShownText text={text} />
      </div>
      <div className="flex flex-wrap gap-4 justify-center mb-6">
        <button
          className={`btn btn-primary flex items-center gap-3 px-8 font-medium shadow-sm hover:shadow transition-all duration-200 ${isCopied() ? 'animate-copy-confirm' : ''}`}
          onClick={() => copy(text)}
          aria-label={t('secret.buttonCopyToClipboard')}
        >
          <CopyIcon className="h-5 w-5" />
          {isCopied()
            ? t('secret.buttonCopied')
            : t('secret.buttonCopyToClipboard')}
        </button>

        {!tooLongForQRCode && (
          <button
            className="btn btn-outline btn-primary flex items-center gap-3 px-8 font-medium shadow-sm hover:shadow transition-all duration-200"
            onClick={() => setShowQR(v => !v)}
            type="button"
            aria-label={
              showQR ? t('secret.hideQrCode') : t('secret.showQrCode')
            }
          >
            <QrCodeIcon className="h-5 w-5" />
            {showQR ? t('secret.hideQrCode') : t('secret.showQrCode')}
          </button>
        )}
      </div>
      {showQR && !tooLongForQRCode && (
        <div className="mt-8 flex justify-center">
          <div className="border border-base-300 rounded-lg p-6 shadow-sm">
            <QRCodeSVG size={250} style={{ height: 'auto' }} value={text} />
          </div>
        </div>
      )}
    </>
  );
}
