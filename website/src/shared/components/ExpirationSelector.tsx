import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { flushSync } from 'react-dom';
import { useConfig } from '@shared/hooks/useConfig';
import {
  dateTimeExpiration,
  localDateTime,
  maxDeadline,
  durationParts,
  expirationPresets,
  validExpiration,
} from '@shared/lib/expiration';

interface Props {
  value: string;
  onChange: (value: string) => void;
  legend?: string;
}

export function ExpirationSelector({ value, onChange, legend }: Props) {
  const config = useConfig();
  const { t, i18n } = useTranslation();
  const id = useId();
  const pickerRef = useRef<HTMLInputElement>(null);
  const hasCustomDeadline = useRef(value.startsWith('at:'));
  const [now, setNow] = useState(Date.now);
  // Set when a deadline past the maximum was moved back; cleared on the next edit.
  const [clampedTo, setClampedTo] = useState('');
  // The current custom deadline as an absolute value, until the next edit.
  // Reopening Custom reuses it: reparsing the displayed local time would pick
  // the earlier occurrence of a repeated daylight saving hour. Seeded from the
  // incoming value, since forms remount the selector with a kept deadline.
  const customDeadline = useRef(value.startsWith('at:') ? value : '');
  const [custom, setCustom] = useState(
    value.startsWith('at:') || !expirationPresets.includes(Number(value)),
  );
  const [dateTime, setDateTime] = useState(() =>
    localDateTime(
      value.startsWith('at:')
        ? Number(value.slice(3))
        : (Math.floor(Date.now() / 1000) + Number(value)) * 1000,
    ),
  );
  useEffect(() => {
    if (!custom || !config.ALLOW_CUSTOM_EXPIRATION) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [custom, config.ALLOW_CUSTOM_EXPIRATION]);
  const labels = [
    t('expiration.optionOneHourLabel'),
    t('expiration.optionOneDayLabel'),
    t('expiration.optionOneWeekLabel'),
  ];
  function formatDuration(seconds: number) {
    const preset = expirationPresets.indexOf(seconds);
    if (preset >= 0)
      return labels[preset].toLocaleLowerCase(i18n.resolvedLanguage);
    const parts = durationParts(seconds);
    return new Intl.NumberFormat(i18n.resolvedLanguage, {
      style: 'unit',
      unit: (
        { 1: 'second', 60: 'minute', 3600: 'hour', 86400: 'day' } as Record<
          number,
          string
        >
      )[parts.unit],
      unitDisplay: 'long',
    }).format(Number(parts.amount));
  }
  if (config.FORCE_EXPIRATION !== undefined) {
    return (
      <p className="mt-6 text-sm font-medium">
        {t('expiration.forced', {
          expiration: formatDuration(config.FORCE_EXPIRATION),
        })}
      </p>
    );
  }
  const presets = expirationPresets.filter(
    seconds =>
      !config.ALLOW_CUSTOM_EXPIRATION ||
      (seconds >= config.MIN_EXPIRATION && seconds <= config.MAX_EXPIRATION),
  );
  const invalid = !validExpiration(value, config, now);
  const bounds = t('expiration.bounds', {
    min: formatDuration(config.MIN_EXPIRATION),
    max: formatDuration(config.MAX_EXPIRATION),
  });
  function update(nextDateTime: string) {
    setClampedTo('');
    customDeadline.current = '';
    hasCustomDeadline.current = true;
    setDateTime(nextDateTime);
    onChange(dateTimeExpiration(nextDateTime, config));
  }
  // Clamp once editing finishes, not while a date is still being typed. Values
  // below the minimum stay invalid: moving them later would keep a secret
  // longer than intended.
  // Returns whether the deadline was moved.
  function clampToMaximum() {
    // Compare and set absolute timestamps, not datetime-local strings: during
    // a repeated daylight saving hour the strings do not keep instant order,
    // and parsing one picks the earlier occurrence. Read the clock now: the
    // timer snapshot can be up to a second old, which would move a deadline
    // that has just become valid. Only move a deadline the server would
    // refuse (the same whole-second bound as validExpiration); the
    // replacement is the latest whole minute.
    const clock = Date.now();
    const latest = maxDeadline(config, clock);
    if (
      !value.startsWith('at:') ||
      Number(value.slice(3)) <=
        (Math.floor(clock / 1000) + config.MAX_EXPIRATION) * 1000
    )
      return false;
    hasCustomDeadline.current = true;
    customDeadline.current = `at:${latest}`;
    setDateTime(localDateTime(latest));
    onChange(customDeadline.current);
    setClampedTo(
      new Intl.DateTimeFormat(i18n.resolvedLanguage, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      }).format(latest),
    );
    return true;
  }
  const narrowPolicy = config.MAX_EXPIRATION - config.MIN_EXPIRATION < 60;
  function selectCustom() {
    if (narrowPolicy) {
      setCustom(true);
      return;
    }
    // Relative presets start counting at submission. Seed the first custom
    // deadline from the current preset and time, then retain explicit choices.
    const nextDateTime = hasCustomDeadline.current
      ? dateTime
      : localDateTime((Math.floor(Date.now() / 1000) + Number(value)) * 1000);
    // Mount the input synchronously so showPicker runs within the user's click.
    flushSync(() => {
      setCustom(true);
      setNow(Date.now());
      if (customDeadline.current) onChange(customDeadline.current);
      else update(nextDateTime);
    });
    const picker = pickerRef.current;
    picker?.focus();
    try {
      picker?.showPicker?.();
    } catch {
      // Browsers without picker support (or embedded restrictions) retain focus
      // so the date and time can still be entered directly.
    }
  }
  return (
    <fieldset className="form-control mt-6">
      <legend className="label-text font-semibold text-base">
        {legend || t('expiration.legend')}
      </legend>
      <div className="grid grid-cols-2 gap-2 mt-2 sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none">
        {presets.map(seconds => (
          <input
            key={seconds}
            type="radio"
            name={id}
            value={seconds}
            checked={!custom && Number(value) === seconds}
            onChange={() => {
              setCustom(false);
              onChange(String(seconds));
            }}
            aria-label={labels[expirationPresets.indexOf(seconds)]}
            className="btn min-h-11 h-auto py-2 px-3 text-sm checked:bg-primary checked:text-primary-content checked:border-primary"
          />
        ))}
        {config.ALLOW_CUSTOM_EXPIRATION && (
          <input
            type="radio"
            name={id}
            checked={custom}
            onClick={() => {
              if (custom) selectCustom();
            }}
            onChange={selectCustom}
            aria-label={t('expiration.custom')}
            className="btn min-h-11 h-auto py-2 px-3 text-sm checked:bg-primary checked:text-primary-content checked:border-primary"
          />
        )}
      </div>
      {config.ALLOW_CUSTOM_EXPIRATION && custom && narrowPolicy && (
        <div className="mt-3">
          <label
            htmlFor={`${id}-duration`}
            className="mb-2 block text-sm font-medium"
          >
            {t('expiration.custom')}
          </label>
          <select
            id={`${id}-duration`}
            value={value}
            onChange={e => onChange(e.target.value)}
            className="select w-full h-12"
          >
            {Array.from(
              { length: config.MAX_EXPIRATION - config.MIN_EXPIRATION + 1 },
              (_, index) => config.MIN_EXPIRATION + index,
            ).map(seconds => (
              <option key={seconds} value={String(seconds)}>
                {formatDuration(seconds)}
              </option>
            ))}
          </select>
        </div>
      )}
      {config.ALLOW_CUSTOM_EXPIRATION && custom && !narrowPolicy && (
        <div className="mt-3">
          <label
            htmlFor={`${id}-datetime`}
            className="mb-2 block text-sm font-medium"
          >
            {t('expiration.dateTime')}
          </label>
          <input
            ref={pickerRef}
            id={`${id}-datetime`}
            type="datetime-local"
            dir="ltr"
            step="60"
            required
            // No native min/max: they compare local strings, which contradict
            // each other or reject a valid deadline during a repeated daylight
            // saving hour. validExpiration checks the absolute deadline on
            // every submit path instead.
            value={dateTime}
            onChange={e => update(e.target.value)}
            onBlur={clampToMaximum}
            onKeyDown={e => {
              // Enter also finishes editing. Clamp, and hold this submission
              // so the adjusted deadline is seen before the secret is created.
              // Stop propagation too: the form submits on Ctrl/Cmd+Enter. A
              // held key repeats, so only a fresh press submits, as the form's
              // own shortcut handler does.
              if (e.key === 'Enter' && (e.repeat || clampToMaximum())) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            aria-invalid={invalid}
            aria-describedby={`${id}-hint ${id}-timezone`}
            className={`input w-full min-w-0 h-12 bg-base-200/40 text-base font-medium tabular-nums transition-colors focus:outline-2 focus:outline-offset-2 ${
              invalid
                ? 'border-error focus:outline-error'
                : 'border-base-content/25 hover:border-base-content/50 focus:border-primary focus:outline-primary'
            }`}
          />
          <p
            id={`${id}-timezone`}
            className="mt-2 text-sm text-base-content/75"
          >
            {t('expiration.timezone', {
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            })}
          </p>
          <p
            id={`${id}-hint`}
            className={`mt-2 text-sm ${invalid ? 'text-error' : 'text-base-content/75'}`}
            role={invalid ? 'alert' : undefined}
          >
            {invalid
              ? t('expiration.invalid', {
                  min: formatDuration(config.MIN_EXPIRATION),
                  max: formatDuration(config.MAX_EXPIRATION),
                })
              : bounds}
          </p>
          <p
            role="status"
            className={clampedTo ? 'mt-2 text-sm text-warning' : undefined}
          >
            {clampedTo
              ? t('expiration.clamped', {
                  max: formatDuration(config.MAX_EXPIRATION),
                  deadline: clampedTo,
                })
              : ''}
          </p>
        </div>
      )}
    </fieldset>
  );
}
