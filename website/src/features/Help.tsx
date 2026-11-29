import { useConfig } from '@shared/hooks/useConfig';
import { useTranslation } from 'react-i18next';

// [translation key part, icon path]
const TOPICS = [
  [
    'encrypted',
    'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z',
  ],
  [
    'share',
    'M7.217 10.907a2.25 2.25 0 1 0 0 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186 9.566-5.314m-9.566 7.5 9.566 5.314m0 0a2.25 2.25 0 1 0 3.935 2.186 2.25 2.25 0 0 0-3.935-2.186Zm0-12.814a2.25 2.25 0 1 0 3.933-2.185 2.25 2.25 0 0 0-3.933 2.185Z',
  ],
  [
    'deleted',
    'M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M8 7V5a2 2 0 012-2h4a2 2 0 012 2v2',
  ],
  [
    'lost',
    'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z',
  ],
] as const;

export default function Help() {
  const { t } = useTranslation();
  const { FORCE_ONETIME_SECRETS } = useConfig();
  return (
    <>
      <h2 className="text-3xl font-medium tracking-tight mb-4">
        {t('help.title')}
      </h2>
      <p className="text-base-content/70 leading-relaxed max-w-2xl">
        {t('help.intro')}
      </p>
      <ul className="mt-8 grid gap-x-8 gap-y-6 sm:grid-cols-2">
        {TOPICS.map(([key, icon]) => (
          <li key={key} className="flex gap-3">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="size-6 shrink-0 text-primary"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d={icon} />
            </svg>
            <div>
              <h3 className="font-medium text-base-content">
                {t(`help.${key}Title`)}
              </h3>
              <p className="text-sm text-base-content/70 leading-relaxed mt-1">
                {key === 'deleted' && FORCE_ONETIME_SECRETS
                  ? t('help.deletedTextOneTime')
                  : t(`help.${key}Text`, {
                      option: t('create.inputOneTimeLabel'),
                    })}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
