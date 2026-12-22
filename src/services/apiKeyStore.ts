// Browser-only storage for user-supplied keys (saved strictly in localStorage, never in code/repo)
const GEMINI_API_KEY_STORAGE_KEY = 'svara_gemini_api_key_v1';
const GOOGLE_CLIENT_ID_STORAGE_KEY = 'svara_google_oauth_client_id_v1';

type StorageListener = () => void;
const geminiKeyListeners = new Set<StorageListener>();
const googleClientIdListeners = new Set<StorageListener>();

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
  geminiKeyListeners.forEach((fn) => fn());
}

export function clearGeminiApiKey(): void {
  setGeminiApiKey('');
}

export function subscribeGeminiApiKeyChange(listener: StorageListener): () => void {
  geminiKeyListeners.add(listener);
  return () => {
    geminiKeyListeners.delete(listener);
  };
}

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

export function subscribeGoogleClientIdChange(listener: StorageListener): () => void {
  googleClientIdListeners.add(listener);
  return () => {
    googleClientIdListeners.delete(listener);
  };
}
