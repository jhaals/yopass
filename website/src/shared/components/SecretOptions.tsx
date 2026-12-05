import { useId, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { EyeIcon, FireIcon, KeyIcon, MailIcon, UserIcon } from './icons';
import type { UseFormRegister, UseFormSetValue } from 'react-hook-form';
import { ExpirationSelector } from './ExpirationSelector';
import { useConfig } from '@shared/hooks/useConfig';
import type {
  EmailNotifyState,
  RecipientState,
} from '@shared/hooks/useSecretForm';

type SecretFormFields = {
  expiration: string;
  oneTime: boolean;
  generateKey: boolean;
  customPassword: string;
};

interface SecretOptionsProps<T extends SecretFormFields> {
  register: UseFormRegister<T>;
  setValue: UseFormSetValue<T>;
  oneTime: boolean;
  setOneTime: (value: boolean) => void;
  generateKey: boolean;
  setGenerateKey: (value: boolean) => void;
  customPassword: string;
  setCustomPassword: (value: string) => void;
  requireAuth: boolean;
  setRequireAuth: (value: boolean) => void;
  readReceipt?: boolean;
  setReadReceipt?: (value: boolean) => void;
  emailNotify?: EmailNotifyState;
  recipient?: RecipientState;
  expirationLabel?: string;
  expiration: string;
}

// A checkbox option shown as a selectable tile. Extra props go to the input.
function OptionTile({
  icon,
  label,
  hint,
  ...input
}: {
  icon: ReactNode;
  label: string;
  hint: string;
} & ComponentProps<'input'>) {
  const id = useId();
  return (
    <label className="relative flex items-center gap-3 sm:block cursor-pointer rounded-box border border-base-300 p-4 transition-colors hover:border-primary/60 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
      <input
        type="checkbox"
        className="checkbox checkbox-primary checkbox-sm absolute top-3 end-3"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        {...input}
      />
      <span className="grid place-items-center size-10 rounded-field bg-base-200 text-primary shrink-0 sm:mb-3">
        {icon}
      </span>
      <span className="block pe-6">
        <span id={`${id}-label`} className="font-medium block">
          {label}
        </span>
        <span
          id={`${id}-hint`}
          className="block text-xs text-base-content/60 mt-1"
        >
          {hint}
        </span>
      </span>
    </label>
  );
}

export function SecretOptions<T extends SecretFormFields>({
  register: registerProp,
  setValue: setValueProp,
  oneTime,
  setOneTime,
  generateKey,
  setGenerateKey,
  customPassword,
  setCustomPassword,
  requireAuth,
  setRequireAuth,
  readReceipt,
  setReadReceipt,
  emailNotify,
  recipient,
  expirationLabel,
  expiration,
}: SecretOptionsProps<T>) {
  const register = registerProp as unknown as UseFormRegister<SecretFormFields>;
  const setValue = setValueProp as unknown as UseFormSetValue<SecretFormFields>;
  const { t } = useTranslation();
  const config = useConfig();
  // A recipient implies sign-in, so it replaces the "require sign-in" toggle.
  const restricted = !!recipient?.address;

  return (
    <>
      <ExpirationSelector
        value={expiration}
        onChange={value => setValue('expiration', value)}
        legend={expirationLabel}
      />

      <div className="mt-6 grid gap-3 grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
        {!config?.FORCE_ONETIME_SECRETS && (
          <OptionTile
            icon={<FireIcon className="size-5" />}
            label={t('create.inputOneTimeLabel')}
            hint={t('create.inputOneTimeHint')}
            {...register('oneTime')}
            checked={oneTime}
            onChange={() => setOneTime(!oneTime)}
          />
        )}
        {!config?.FORCE_GENERATED_KEY && (
          <OptionTile
            icon={<KeyIcon className="size-5" />}
            label={t('create.inputGenerateKeyLabel')}
            hint={t('create.inputGenerateKeyHint')}
            {...register('generateKey')}
            checked={generateKey}
            onChange={() => setGenerateKey(!generateKey)}
          />
        )}
        {config?.OIDC_ENABLED && !restricted && (
          <OptionTile
            icon={<UserIcon className="size-5" />}
            label={t('create.inputRequireAuthLabel')}
            hint={t('create.inputRequireAuthHint')}
            checked={requireAuth}
            onChange={() => setRequireAuth(!requireAuth)}
          />
        )}
        {config?.READ_RECEIPTS && setReadReceipt && (
          <OptionTile
            icon={<EyeIcon className="size-5" />}
            label={t('create.inputReadReceiptLabel')}
            hint={t('create.inputReadReceiptHint')}
            checked={readReceipt}
            onChange={() => setReadReceipt(!readReceipt)}
          />
        )}
        {emailNotify?.available && (
          <OptionTile
            icon={<MailIcon className="size-5" />}
            label={t('create.inputEmailNotifyLabel')}
            hint={t('create.inputEmailNotifyHint')}
            checked={emailNotify.enabled}
            onChange={() => emailNotify.setEnabled(!emailNotify.enabled)}
          />
        )}
      </div>

      {recipient?.available && (
        <div className="mt-4">
          <label className="label" htmlFor="recipient">
            <span className="label-text font-medium">
              {t('create.inputRecipientLabel')}
            </span>
          </label>
          <input
            id="recipient"
            type="email"
            autoComplete="off"
            className="input input-bordered w-full focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            value={recipient.value}
            onChange={e => recipient.setValue(e.target.value)}
            aria-describedby="recipientHint"
          />
          <p id="recipientHint" className="text-xs text-base-content/60 mt-2">
            {config.RECIPIENT_EMAIL_CODE
              ? t('create.inputRecipientHintCode')
              : t('create.inputRecipientHint')}
          </p>
        </div>
      )}

      {emailNotify?.enabled && (
        <div className="mt-4">
          <label className="label" htmlFor="emailLabel">
            <span className="label-text font-medium">
              {t('create.inputEmailLabelLabel')}
            </span>
          </label>
          <input
            id="emailLabel"
            type="text"
            maxLength={100}
            className="input input-bordered w-full focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            value={emailNotify.label}
            onChange={e => emailNotify.setLabel(e.target.value)}
            aria-describedby="emailLabelHint"
          />
          <p id="emailLabelHint" className="text-xs text-base-content/60 mt-2">
            {t('create.inputEmailLabelHint')}
          </p>
        </div>
      )}

      {!generateKey && !config?.FORCE_GENERATED_KEY && (
        <div className="mt-4">
          <label className="label" htmlFor="customPassword">
            <span className="label-text font-medium">
              {t('create.inputCustomPasswordLabel')}
            </span>
          </label>
          <input
            id="customPassword"
            type="password"
            {...register('customPassword')}
            className="input input-bordered w-full focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            value={customPassword}
            onChange={e => setCustomPassword(e.target.value)}
            placeholder={t('create.inputCustomPasswordPlaceholder')}
          />
        </div>
      )}
    </>
  );
}
