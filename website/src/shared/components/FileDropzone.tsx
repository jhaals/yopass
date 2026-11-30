import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { safeFilename } from '@shared/lib/safeFilename';
import { formatBytes } from '@shared/lib/formatBytes';
import { fileExtension } from '@shared/lib/fileExtension';
import { DocumentIcon, UploadIcon, XMarkIcon } from '@shared/components/icons';

interface FileDropzoneProps {
  id: string;
  file: File | null;
  onSelect: (file: File) => void;
  onRemove: () => void;
  maxFileSize?: string;
  // Percent while encrypting and uploading; null when idle.
  progress?: number | null;
  // Locks the picker, e.g. while a submit without progress is running.
  disabled?: boolean;
}

// Drop or pick one file. Shows the chosen file as a card with remove, and the
// upload progress inside that card.
export function FileDropzone({
  id,
  file,
  onSelect,
  onRemove,
  maxFileSize,
  progress = null,
  disabled = false,
}: FileDropzoneProps) {
  const { t } = useTranslation();
  const [dragActive, setDragActive] = useState(false);
  const uploading = progress !== null;
  const locked = disabled || uploading;

  return (
    <div
      onDragOver={e => {
        e.preventDefault();
        if (!locked) setDragActive(true);
      }}
      onDragLeave={e => {
        e.preventDefault();
        // Moving onto a child element also fires dragleave; only a real exit counts.
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragActive(false);
      }}
      onDrop={e => {
        e.preventDefault();
        setDragActive(false);
        if (locked) return;
        const f = e.dataTransfer.files?.[0];
        if (f) onSelect(f);
      }}
    >
      {/* sr-only, not hidden, so the picker stays reachable by keyboard */}
      <input
        type="file"
        className="peer sr-only"
        id={id}
        disabled={locked}
        onChange={e => {
          const f = e.target.files?.[0];
          if (f) onSelect(f);
          // Lets the same file be picked again after removing it.
          e.target.value = '';
        }}
      />
      {file ? (
        <div
          className={`rounded-box border bg-base-100 p-4 shadow-sm transition-all duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-primary ${
            dragActive
              ? 'border-primary ring-4 ring-primary/20'
              : 'border-base-300'
          }`}
        >
          <div className="flex items-center gap-4">
            <label
              htmlFor={id}
              className={`flex items-center gap-4 min-w-0 flex-1 ${
                locked ? '' : 'cursor-pointer'
              }`}
            >
              <span className="flex items-center justify-center w-11 h-13 shrink-0 rounded-field border border-primary/30 bg-primary/10 text-xs font-bold uppercase">
                {fileExtension(file.name) ?? (
                  <DocumentIcon className="w-5 h-5" />
                )}
              </span>
              <span className="flex flex-col gap-0.5 min-w-0">
                <bdi dir="ltr" className="font-semibold truncate">
                  {safeFilename(file.name)}
                </bdi>
                <span className="text-sm text-base-content/60">
                  {uploading ? (
                    t('upload.encrypting')
                  ) : (
                    <bdi>{formatBytes(file.size)}</bdi>
                  )}
                </span>
              </span>
            </label>
            {uploading ? (
              <span className="font-semibold tabular-nums">{progress}%</span>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-square"
                aria-label={t('upload.removeFile')}
                title={t('upload.removeFile')}
                disabled={locked}
                onClick={() => {
                  onRemove();
                  // The button unmounts; keep keyboard focus on the picker.
                  document.getElementById(id)?.focus();
                }}
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            )}
          </div>
          {uploading && (
            <progress
              className="progress progress-primary w-full mt-4 block"
              value={progress}
              max="100"
              aria-label={t('upload.encrypting')}
            />
          )}
        </div>
      ) : (
        <label
          htmlFor={id}
          className={`flex flex-col items-center gap-4 rounded-box border-2 p-8 text-center cursor-pointer transition-all duration-200 [&_*]:pointer-events-none peer-focus-visible:ring-2 peer-focus-visible:ring-primary ${
            dragActive
              ? 'border-solid border-primary bg-primary/20 ring-4 ring-primary/25'
              : 'border-dashed border-primary/40 bg-primary/5 hover:border-primary hover:bg-primary/10'
          }`}
        >
          <span
            className={`flex items-center justify-center w-14 h-14 rounded-full bg-primary text-primary-content ring-8 ring-primary/15 transition-transform duration-200 ${
              dragActive ? '-translate-y-1 scale-110' : ''
            }`}
          >
            <UploadIcon className="w-6 h-6" />
          </span>
          <span className="flex flex-col gap-1">
            <span className="font-semibold">{t('upload.dragDropText')}</span>
            {maxFileSize && (
              <span className="text-sm text-base-content/60">
                {t('upload.maxFileSize', { size: maxFileSize })}
              </span>
            )}
          </span>
        </label>
      )}
    </div>
  );
}
