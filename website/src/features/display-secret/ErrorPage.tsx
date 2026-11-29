import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useConfig } from '@shared/hooks/useConfig';
import { useAuth } from '@shared/hooks/useAuth';

export default function ErrorPage() {
  const { t } = useTranslation();
  const { READ_ONLY, REQUIRE_AUTH } = useConfig();
  const { isAuthenticated } = useAuth();
  // Offer creation only to someone who would land on the form, not a gate.
  const canCreate = !READ_ONLY && (!REQUIRE_AUTH || isAuthenticated);
  const reasons = [
    {
      title: t('error.titleOpened'),
      text: [
        t('error.subtitleOpenedBefore'),
        t('error.subtitleOpenedCompromised'),
      ],
    },
    { title: t('error.titleExpired'), text: [t('error.subtitleExpired')] },
    {
      title: t('error.titleBrokenLink'),
      text: [t('error.subtitleBrokenLink')],
    },
  ];
  return (
    <div className="max-w-xl mx-auto flex flex-col items-center text-center animate-result-enter">
      {/* an empty envelope: the secret that was here is gone */}
      <svg
        aria-hidden="true"
        className="h-32 w-auto text-base-content"
        viewBox="0 0 168 132"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect
          className="fill-base-100"
          x="24"
          y="44"
          width="120"
          height="76"
          rx="10"
        />
        <path className="fill-base-100" d="M24 54 84 14l60 40" />
        <path d="M26 56 84 92l58-36" />
        <g strokeWidth="2" opacity="0.7">
          <rect
            className="fill-base-100"
            x="60"
            y="30"
            width="48"
            height="34"
            rx="5"
            strokeDasharray="5 6"
          />
          <circle cx="84" cy="47" r="4" strokeDasharray="3 4" />
        </g>
        <path
          className="stroke-primary"
          d="M146 22v10M141 27h10M14 82v8M10 86h8"
        />
      </svg>
      <h2 className="mt-7 text-4xl font-semibold tracking-tight text-base-content">
        {t('error.title')}
      </h2>
      <p className="mt-3 text-lg text-base-content/70">{t('error.subtitle')}</p>
      {canCreate && (
        <Link to="/" className="btn btn-primary mt-6">
          {t('create.title')}
        </Link>
      )}

      <details
        open
        className="collapse collapse-arrow mt-9 w-full border border-base-300 bg-base-100 text-start"
      >
        <summary className="collapse-title font-semibold">
          {t('error.why')}
        </summary>
        <dl className="collapse-content divide-y divide-base-300 text-sm">
          {reasons.map(({ title, text }) => (
            <div
              key={title}
              className="flex flex-col gap-1 py-3 sm:flex-row sm:gap-4"
            >
              <dt className="shrink-0 font-semibold text-base-content sm:w-32">
                {title}
              </dt>
              <dd className="leading-relaxed text-base-content/70">
                {text.map(line => (
                  <p key={line}>{line}</p>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
