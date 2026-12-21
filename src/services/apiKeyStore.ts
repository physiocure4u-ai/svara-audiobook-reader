const GEMINI_API_KEY_STORAGE_KEY = 'svara_gemini_api_key_v1';

type ApiKeyListener = () => void;
const listeners = new Set<ApiKeyListener>();

export class MissingApiKeyError extends Error {
  public readonly isMissingApiKey = true;

  constructor(
    message = 'No Gemini API key saved in this browser. Open Settings to paste your Gemini API key.'
  ) {
    super(message);
    this.name = 'MissingApiKeyError';
  }
}

export function isMissingApiKeyError(err: unknown): boolean {
  return (
    err instanceof MissingApiKeyError ||
    Boolean((err as { isMissingApiKey?: boolean } | null)?.isMissingApiKey)
  );
}

export function getGeminiApiKey(): string {
  try {
    return (localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function hasGeminiApiKey(): boolean {
  return getGeminiApiKey().length > 0;
}

export function setGeminiApiKey(rawKey: string): void {
  const cleaned = rawKey.trim();
  try {
    if (cleaned) {
      localStorage.setItem(GEMINI_API_KEY_STORAGE_KEY, cleaned);
    } else {
      localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  listeners.forEach((fn) => fn());
}

export function clearGeminiApiKey(): void {
  setGeminiApiKey('');
}

export function requireGeminiApiKey(): string {
  const key = getGeminiApiKey();
  if (!key) {
    throw new MissingApiKeyError();
  }
  return key;
}

export function subscribeApiKeyChange(listener: ApiKeyListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Browser-only storage for Google Drive OAuth Client ID (used on GitHub Pages / static hosts)
const GOOGLE_CLIENT_ID_STORAGE_KEY = 'svara_google_oauth_client_id_v1';
const googleClientIdListeners = new Set<ApiKeyListener>();

export function getGoogleClientId(): string {
  try {
    return (localStorage.getItem(GOOGLE_CLIENT_ID_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function hasGoogleClientId(): boolean {
  return getGoogleClientId().length > 0;
}

export function setGoogleClientId(rawClientId: string): void {
  const cleaned = rawClientId.trim();
  try {
    if (cleaned) {
      localStorage.setItem(GOOGLE_CLIENT_ID_STORAGE_KEY, cleaned);
    } else {
      localStorage.removeItem(GOOGLE_CLIENT_ID_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  googleClientIdListeners.forEach((fn) => fn());
}

export function clearGoogleClientId(): void {
  setGoogleClientId('');
}

export function subscribeGoogleClientIdChange(listener: ApiKeyListener): () => void {
  googleClientIdListeners.add(listener);
  return () => {
    googleClientIdListeners.delete(listener);
  };
}
