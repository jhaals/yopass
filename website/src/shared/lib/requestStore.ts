import { readStoredList, writeStoredList } from './localStore';

// Local persistence for secret requests created in this browser. The private
// key stays in this browser. The management token is sent only when authorizing
// retrieval, revocation, or key rotation.
// Both are persisted unencrypted in localStorage to survive browser restarts.
// Same-origin scripts and anyone with access to the browser profile can read
// them. This is a client-side trust boundary, not encrypted-at-rest storage.

export interface StoredRequest {
  id: string;
  label?: string;
  // Decrypts the label and note on the server. Kept so the link, which is
  // the only other place it lives, can be shown again.
  labelKey?: string;
  privateKey: string;
  publicKey: string;
  fingerprint: string;
  token: string;
  createdAt: number;
  expiresAt: number;
  revoked?: boolean;
  collected?: boolean;
  // Local cache of the terminal fulfilled state, so the navbar and request
  // list can stop polling a request once its secret has been provided.
  fulfilled?: boolean;
}

const STORAGE_KEY = 'yopass-secret-requests';

// Fired on window whenever the stored requests change, so other components
// (e.g. the navbar counter) can refresh without polling localStorage.
export const REQUESTS_CHANGED_EVENT = 'yopass-requests-changed';

export function listStoredRequests(): StoredRequest[] {
  // Records stored before the import limits keep their key and token. A label
  // over the limit is cut to it, which the next write stores.
  return readStoredList(STORAGE_KEY, isStoredRequest).map(r =>
    r.label !== undefined && r.label.length > MAX_LABEL_LENGTH
      ? { ...r, label: r.label.slice(0, MAX_LABEL_LENGTH) }
      : r,
  );
}

function persist(requests: StoredRequest[]) {
  writeStoredList(STORAGE_KEY, REQUESTS_CHANGED_EVENT, requests);
}

export function saveStoredRequest(request: StoredRequest) {
  const requests = listStoredRequests().filter(r => r.id !== request.id);
  requests.unshift(request);
  persist(requests);
}

export function updateStoredRequest(id: string, patch: Partial<StoredRequest>) {
  persist(
    listStoredRequests().map(r => (r.id === id ? { ...r, ...patch } : r)),
  );
}

// Caches the fulfilled terminal state for the given requests in a single
// write. Pollers that discover several fulfilled requests in one pass use this
// so only one REQUESTS_CHANGED_EVENT is emitted (and none when nothing
// changed), which keeps the change event from re-entering an in-flight poll.
export function markRequestsFulfilled(ids: string[]) {
  if (ids.length === 0) return;
  const mark = new Set(ids);
  const requests = listStoredRequests();
  if (!requests.some(r => mark.has(r.id) && !r.fulfilled)) return;
  try {
    persist(
      requests.map(r => (mark.has(r.id) ? { ...r, fulfilled: true } : r)),
    );
  } catch (error) {
    // The flag only saves later lookups. The pollers already hold the state
    // the server reported and must go on to show it when it cannot be cached.
    console.error('Unable to cache fulfilled requests:', error);
  }
}

export function removeStoredRequest(id: string) {
  persist(listStoredRequests().filter(r => r.id !== id));
}

// Removes all requests whose secret has already been collected. Local-only:
// collected requests no longer exist on the server.
export function clearCollectedRequests() {
  persist(listStoredRequests().filter(r => !r.collected));
}

// Wipes every stored request, including private keys and tokens.
export function clearAllStoredRequests() {
  persist([]);
}

// Export format for moving a request to another browser. Contains the
// private key and management token — treat the exported file as a secret.
export function exportStoredRequest(request: StoredRequest): string {
  return JSON.stringify({ yopassSecretRequest: 1, ...request }, null, 2);
}

// Thrown when an import names a request that is already stored with a
// different private key or management token.
export class RequestImportConflictError extends Error {
  constructor() {
    super('request is already stored with different credentials');
    this.name = 'RequestImportConflictError';
  }
}

export function importStoredRequest(json: string): StoredRequest {
  const parsed = JSON.parse(json);
  // Preserve compatibility with old exports that contained an invalid cache flag.
  if (
    parsed &&
    typeof parsed === 'object' &&
    typeof parsed.fulfilled !== 'boolean'
  ) {
    delete parsed.fulfilled;
  }
  if (!isStoredRequest(parsed) || !withinServerLimits(parsed)) {
    throw new Error('invalid request export');
  }
  // The ID is public (it is part of the request link), so a file that names
  // it proves nothing. Never let an import replace the only copy of a private
  // key or management token; the entry has to be removed from the list first.
  const stored = listStoredRequests().find(r => r.id === parsed.id);
  if (
    stored &&
    (stored.token !== parsed.token ||
      stored.privateKey !== parsed.privateKey ||
      (stored.labelKey &&
        parsed.labelKey &&
        stored.labelKey !== parsed.labelKey))
  ) {
    throw new RequestImportConflictError();
  }
  const request: StoredRequest = {
    id: parsed.id,
    label: parsed.label,
    // An older export of the same request must not drop the key.
    labelKey: parsed.labelKey || stored?.labelKey,
    privateKey: parsed.privateKey,
    publicKey: parsed.publicKey,
    fingerprint: parsed.fingerprint,
    token: parsed.token,
    createdAt: parsed.createdAt,
    expiresAt: parsed.expiresAt,
    revoked: parsed.revoked,
    collected: parsed.collected,
    fulfilled:
      typeof parsed.fulfilled === 'boolean' ? parsed.fulfilled : undefined,
  };
  saveStoredRequest(request);
  return request;
}

// The longest ID the server accepts (a UUID) and the longest label the create
// form accepts (the server sees only its ciphertext). An imported file
// can carry anything, and the request list renders both in full: laying out
// very long mixed-direction text blocks the page for minutes on every visit.
// Imports are held to these; records already stored are never dropped for
// them, since that would lose their only private key and token, so an ID
// stored before still renders in full.
const MAX_ID_LENGTH = 36;
export const MAX_LABEL_LENGTH = 100;
// The key is part of the link the list renders; the web UI makes 22 characters.
const MAX_LABEL_KEY_LENGTH = 256;

function withinServerLimits(request: StoredRequest): boolean {
  return (
    request.id.length <= MAX_ID_LENGTH &&
    (request.label ?? '').length <= MAX_LABEL_LENGTH &&
    (request.labelKey ?? '').length <= MAX_LABEL_KEY_LENGTH
  );
}

function isStoredRequest(value: unknown): value is StoredRequest {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    (v.label === undefined || typeof v.label === 'string') &&
    (v.labelKey === undefined || typeof v.labelKey === 'string') &&
    (v.revoked === undefined || typeof v.revoked === 'boolean') &&
    (v.collected === undefined || typeof v.collected === 'boolean') &&
    (v.fulfilled === undefined || typeof v.fulfilled === 'boolean') &&
    typeof v.privateKey === 'string' &&
    typeof v.publicKey === 'string' &&
    typeof v.fingerprint === 'string' &&
    typeof v.token === 'string' &&
    typeof v.createdAt === 'number' &&
    Number.isFinite(v.createdAt) &&
    typeof v.expiresAt === 'number' &&
    Number.isFinite(v.expiresAt)
  );
}
