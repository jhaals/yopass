import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { encrypt, createMessage } from 'openpgp';
import { getEncryptionConfig } from '@shared/lib/crypto';
import { errorKey, uploadStreamingFile } from '@shared/lib/api';
import { saveNewReceipt } from '@shared/lib/receiptStore';
import { parseSize } from '@shared/lib/parseSize';
import {
  expirationForSubmission,
  deletionTime,
  initialExpiration,
  invalidExpirationMessage,
  validExpiration,
} from '@shared/lib/expiration';
import { useConfig } from '@shared/hooks/useConfig';
import { useSecretForm } from '@shared/hooks/useSecretForm';
import { SecretOptions } from '@shared/components/SecretOptions';
import { FileDropzone } from '@shared/components/FileDropzone';
import { UploadIcon } from '@shared/components/icons';
import Result from '@features/display-secret/Result';

export default function StreamingUpload() {
  const { t } = useTranslation();
  const config = useConfig();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const uploading = progress !== null;

  const [requireAuth, setRequireAuth] = useState(false);
  const [receiptToken, setReceiptToken] = useState<string | undefined>();

  const {
    readReceipt,
    setReadReceipt,
    emailNotify,
    oneTime,
    setOneTime,
    generateKey,
    setGenerateKey,
    customPassword,
    setCustomPassword,
    result,
    setResult,
    getPassword,
    isCustomPassword,
    recipient,
  } = useSecretForm();

  const [expiration, setExpiration] = useState(() => initialExpiration(config));
  const invalidExpiration = invalidExpirationMessage(t, config);

  function validateFile(f: File): boolean {
    const maxBytes = parseSize(config.MAX_FILE_SIZE ?? '');
    if (maxBytes > 0 && f.size > maxBytes) {
      setError(
        t('upload.fileTooLarge', { maxSize: config.MAX_FILE_SIZE ?? '' }),
      );
      setFile(null);
      return false;
    }
    setError(null);
    setFile(f);
    return true;
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setProgress(null);
    if (!validExpiration(expiration, config)) {
      setError(invalidExpiration);
      return;
    }
    if (!file) {
      setError(t('upload.errorSelectFile'));
      return;
    }

    const pw = getPassword();
    try {
      setProgress(0);

      // Create a streaming OpenPGP message from the file
      const message = await createMessage({
        binary: file.stream() as ReadableStream<Uint8Array>,
        filename: file.name,
      });

      // Encrypt with binary format (not armored) for efficiency
      const encrypted = await encrypt({
        message,
        passwords: pw,
        config: getEncryptionConfig(config.ARGON2),
        format: 'binary',
      });

      // Pipe the encrypted stream through a progress-tracking transform,
      // then let the browser collect it into a Blob. Using new Response().blob()
      // allows the browser to back the Blob with temp files for large uploads
      // instead of holding all chunks in JS heap memory.
      const totalSize = file.size;
      let processed = 0;
      let lastProgress = -1;
      const progressStream = (
        encrypted as ReadableStream<Uint8Array>
      ).pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk);
            processed += chunk.byteLength;
            if (totalSize > 0) {
              const next = Math.min(
                90,
                Math.round((processed / totalSize) * 100),
              );
              if (next !== lastProgress) {
                lastProgress = next;
                setProgress(next);
              }
            }
          },
        }),
      );
      const encryptedBlob = await new Response(progressStream).blob();
      setProgress(95);
      const ttl = expirationForSubmission(expiration, config);
      if (ttl === undefined) throw new Error(invalidExpiration);
      // Taken before the request so a slow upload does not shift it.
      const expiresAt = deletionTime(ttl);

      const uploaded = await uploadStreamingFile({
        body: encryptedBlob,
        expiration: ttl,
        oneTime: config.FORCE_ONETIME_SECRETS || oneTime,
        requireAuth: requireAuth || !!recipient.address,
        recipient: recipient.address || undefined,
        receipt: config.READ_RECEIPTS && readReceipt,
        notify: emailNotify.enabled,
        label: emailNotify.label.trim(),
        oidcEnabled: config.OIDC_ENABLED,
      });
      const { data: res, status } = uploaded;

      if (status !== 200 || !res) {
        const key = errorKey(uploaded);
        setError(
          key ? t(key) : (uploaded.message ?? t('upload.errorFailedToRead')),
        );
        setProgress(null);
        return;
      }

      setReceiptToken(res.receipt_token);
      if (res.receipt_token) {
        // Persist the receipt locally so it stays reachable from the
        // Receipts page after navigating away. The file link and
        // decryption key are intentionally not stored.
        saveNewReceipt(
          res.message,
          res.receipt_token,
          config.FORCE_ONETIME_SECRETS || oneTime,
          ttl,
          'file',
        );
      }
      setResult({
        password: pw,
        uuid: res.message,
        customPassword: isCustomPassword(),
        expiresAt,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProgress(null);
    }
  }

  if (result.uuid) {
    return (
      <Result
        password={result.password}
        uuid={result.uuid}
        prefix="f"
        customPassword={result.customPassword}
        expiresAt={result.expiresAt}
        oneTime={config.FORCE_ONETIME_SECRETS || oneTime}
        receiptToken={receiptToken}
      />
    );
  }

  return (
    <>
      <h2 className="text-3xl font-medium tracking-tight mb-4">
        {t('upload.title')}
      </h2>

      {error && (
        <div
          role="alert"
          className="alert alert-error mb-4 cursor-pointer animate-alert-enter"
          onClick={() => setError(null)}
        >
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={onSubmit}>
        <div className="mb-6">
          <FileDropzone
            id="stream-file-input"
            file={file}
            onSelect={validateFile}
            onRemove={() => {
              setFile(null);
              setError(null);
            }}
            maxFileSize={config.MAX_FILE_SIZE}
            progress={progress}
          />
        </div>

        <SecretOptions
          expiration={expiration}
          onExpirationChange={setExpiration}
          oneTime={oneTime}
          setOneTime={setOneTime}
          generateKey={generateKey}
          setGenerateKey={setGenerateKey}
          customPassword={customPassword}
          setCustomPassword={setCustomPassword}
          requireAuth={requireAuth}
          setRequireAuth={setRequireAuth}
          readReceipt={readReceipt}
          setReadReceipt={setReadReceipt}
          emailNotify={emailNotify}
          recipient={recipient}
          expirationLabel={t('upload.expirationLegendFile')}
        />

        <div className="form-control mt-8">
          <button
            className="btn btn-primary w-full h-12 text-base font-semibold transition-all duration-200"
            type="submit"
            disabled={!file || uploading}
          >
            <UploadIcon className="h-6 w-6 me-2" />
            {t('upload.uploadFileButton')}
          </button>
        </div>
      </form>
    </>
  );
}
