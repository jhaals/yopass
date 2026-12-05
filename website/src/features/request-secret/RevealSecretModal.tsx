import { useTranslation } from 'react-i18next';
import ShownText from '@shared/components/ShownText';
import { isTruncated } from '@shared/lib/shownText';
import { formatBytes } from '@shared/lib/formatBytes';
import { DocumentIcon } from '@shared/components/icons';

export interface RevealedFile {
  data: Uint8Array<ArrayBuffer>;
  filename: string;
}

export interface RevealedSecret {
  id: string;
  secret?: string;
  file?: RevealedFile;
  undecrypted?: boolean;
  timedOut?: boolean;
}

interface RevealSecretModalProps {
  secret?: string;
  file?: RevealedFile;
  undecrypted?: boolean;
  timedOut?: boolean;
  copied: boolean;
  onCopy: () => void;
  onDownload: () => void;
  onClose: () => void;
}

export default function RevealSecretModal({
  secret,
  file,
  undecrypted,
  timedOut,
  copied,
  onCopy,
  onDownload,
  onClose,
}: RevealSecretModalProps) {
  const { t } = useTranslation();
  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box max-w-2xl">
        <h3 className="font-bold text-lg mb-2">{t('request.revealTitle')}</h3>
        <p className="text-sm text-base-content/70 mb-4">
          {file ? t('request.revealFileNotice') : t('request.revealNotice')}
        </p>
        {undecrypted && (
          <div className="alert alert-warning mb-4 text-sm" role="alert">
            {t(
              timedOut
                ? 'request.errorDecryptTimeout'
                : 'request.errorDecryptFailed',
            )}
          </div>
        )}
        {!file && isTruncated(secret ?? '') && (
          <div className="alert alert-warning mb-4 text-sm" role="alert">
            {t('common.textTruncated', { button: t('common.copy') })}
          </div>
        )}
        {file ? (
          <div className="flex items-center gap-3 bg-base-200 border border-base-300 rounded-md p-4">
            <DocumentIcon className="w-8 h-8 shrink-0 text-base-content/60" />
            <div className="min-w-0">
              <div className="font-medium break-words">
                <bdi dir="ltr">{file.filename}</bdi>
              </div>
              <div className="text-xs text-base-content/60">
                <bdi>{formatBytes(file.data.byteLength)}</bdi>
              </div>
            </div>
          </div>
        ) : (
          <pre
            dir="ltr"
            className="bg-base-200 border border-base-300 rounded-md p-4 text-sm whitespace-pre-wrap break-words max-h-72 overflow-y-auto"
          >
            <ShownText text={secret ?? ''} />
          </pre>
        )}
        <div className="modal-action">
          {file ? (
            <button className="btn btn-sm btn-primary" onClick={onDownload}>
              {t('request.buttonDownloadFile')}
            </button>
          ) : (
            <button
              className={`btn btn-sm ${copied ? 'btn-success' : 'btn-primary'}`}
              onClick={onCopy}
            >
              {copied ? t('common.copied') : t('common.copy')}
            </button>
          )}
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            {t('request.buttonClose')}
          </button>
        </div>
      </div>
    </div>
  );
}
