import { useTranslation } from 'react-i18next';
import { useConfig } from '@shared/hooks/useConfig';
import { useCopy } from '@shared/hooks/useCopy';
import { useDateFormat } from '@shared/hooks/useDateFormat';
import { formatDateTime } from '@shared/lib/dateFormat';
import {
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  FireIcon,
  LinkIcon,
} from '@shared/components/icons';
import ReceiptStatus from '@features/display-secret/ReceiptStatus';

interface ResultProps {
  password: string;
  uuid: string;
  prefix: string;
  customPassword: boolean;
  oneTime: boolean;
  // Epoch seconds at which the secret is deleted.
  expiresAt: number;
  receiptToken?: string;
}

// A value with its copy button joined to it. The value stays LTR in every
// language; the field around it flips, so its corners follow the page.
function CopyField({
  value,
  title,
  primary,
  large,
  copied,
  onCopy,
}: {
  value: string;
  title: string;
  primary: boolean;
  large?: boolean;
  copied: boolean;
  onCopy: () => void;
}) {
  const { t } = useTranslation();
  const color = copied
    ? 'btn-success animate-copy-confirm'
    : primary
      ? 'btn-primary'
      : '';
  return (
    <div className="join w-full">
      <div
        className={`join-item flex-1 min-w-0 flex items-center border border-base-300 bg-base-100 ${large ? 'px-4' : 'px-3'}`}
      >
        <code
          dir="ltr"
          title={value}
          className={`flex-1 font-mono truncate ${large ? 'sm:text-base text-sm' : 'text-sm'}`}
        >
          {value}
        </code>
      </div>
      <button
        type="button"
        className={`join-item btn font-medium ${large ? 'sm:btn-lg' : ''} ${color}`}
        onClick={onCopy}
        title={title}
      >
        {copied ? (
          <CheckIcon className="size-4" />
        ) : (
          <CopyIcon className="size-4" />
        )}
        {copied ? t('common.copied') : t('common.copy')}
      </button>
    </div>
  );
}

function Result({
  password,
  uuid,
  prefix,
  customPassword,
  oneTime,
  expiresAt,
  receiptToken,
}: ResultProps) {
  const { t } = useTranslation();
  const config = useConfig();
  const [dateFormat] = useDateFormat();
  const baseURL = config.PUBLIC_URL
    ? config.PUBLIC_URL.replace(/\/$/, '')
    : window.location.origin;
  const oneClickLink = `${baseURL}/#/${prefix}/${uuid}/${password}`;
  const shortLink = `${baseURL}/#/${prefix}/${uuid}`;
  const { copy, isCopied } = useCopy();
  const showOneClick = !config.DISABLE_ONE_CLICK_LINK && !customPassword;
  const fact =
    'flex items-center gap-2 rounded-field bg-base-200 px-3 py-1.5 text-sm';

  // Without a one-click link the short link and key are the main thing to copy.
  const linkAndKey = (
    <div className={`grid gap-4 ${showOneClick ? 'sm:grid-cols-2' : ''}`}>
      {[
        {
          key: 'shortLink',
          value: shortLink,
          title: 'Copy short link',
          label: t('result.rowLabelShortLink'),
          hint: t('result.rowShortLinkDescription'),
        },
        {
          key: 'password',
          value: password,
          title: 'Copy decryption key',
          label: t('result.rowLabelDecryptionKey'),
          hint: t('result.rowDecryptionKeyDescription'),
        },
      ].map(({ key, value, title, label, hint }) => (
        <div key={key} className="min-w-0">
          <div className="font-medium text-sm mb-1.5">{label}</div>
          <CopyField
            value={value}
            title={title}
            primary={!showOneClick}
            copied={isCopied(key)}
            onCopy={() => copy(value, key)}
          />
          <p className="text-xs text-base-content/70 mt-1.5">{hint}</p>
        </div>
      ))}
    </div>
  );

  return (
    <>
      <div className="flex items-center gap-3 mb-2">
        <CheckCircleIcon className="h-7 w-7 text-success animate-result-icon" />
        <h2 className="text-2xl font-medium tracking-tight animate-result-enter">
          {t('result.title')}
        </h2>
      </div>
      <p
        className="text-base animate-result-enter"
        style={{ animationDelay: '50ms' }}
      >
        {t('result.subtitle')}
      </p>
      <ul
        className="flex flex-wrap gap-2 mt-4 mb-6 animate-result-enter"
        style={{ animationDelay: '100ms' }}
      >
        <li className={fact}>
          <ClockIcon className="size-4 shrink-0" />
          {t('result.factExpires', {
            time: formatDateTime(expiresAt, dateFormat),
          })}
        </li>
        {oneTime && (
          <li className={fact}>
            <FireIcon className="size-4 shrink-0" />
            {t('result.factOneTime')}
          </li>
        )}
      </ul>
      <div
        className="rounded-box border border-primary bg-primary/5 p-5 sm:p-6 animate-result-enter"
        style={{ animationDelay: '150ms' }}
      >
        {showOneClick ? (
          <>
            <div className="flex items-center gap-2 font-semibold mb-1">
              <LinkIcon className="size-5 shrink-0" />
              {t('result.rowLabelOneClick')}
            </div>
            <p className="text-sm text-base-content/70 mb-4">
              {t('result.rowOneClickDescription')}
            </p>
            <CopyField
              value={oneClickLink}
              title="Copy one-click link"
              primary
              large
              copied={isCopied('oneClick')}
              onCopy={() => copy(oneClickLink, 'oneClick')}
            />
          </>
        ) : (
          linkAndKey
        )}
      </div>
      {showOneClick && (
        <div
          className="animate-result-enter"
          style={{ animationDelay: '220ms' }}
        >
          <div className="divider my-6 text-xs uppercase text-base-content/70">
            {t('result.separateDivider')}
          </div>
          {linkAndKey}
        </div>
      )}
      {receiptToken && (
        <div className="mt-6">
          <ReceiptStatus uuid={uuid} token={receiptToken} />
        </div>
      )}
      <div className="flex justify-center mt-8">
        <button
          className="btn btn-ghost btn-primary px-8 font-medium transition-all duration-200"
          onClick={() => {
            window.location.href = '/';
          }}
        >
          {t('result.buttonCreateAnother')}
        </button>
      </div>
    </>
  );
}

export default Result;
