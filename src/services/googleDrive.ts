import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type Auth,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { getGoogleClientId } from './apiKeyStore';

export const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
];
const GIS_SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

export interface DriveAccountUser {
  email: string | null;
  displayName: string | null;
}

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisErrorCallbackPayload {
  type?: string;
  message?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: GisTokenResponse) => void;
            error_callback?: (error: GisErrorCallbackPayload) => void;
          }) => GisTokenClient;
          revoke?: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

/**
 * Returns true when running on AI Studio / localhost where Firebase Auth OAuth works out of the box.
 */
export function isAiStudioOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.run.app') ||
    host.endsWith('.web.app') ||
    host.endsWith('.firebaseapp.com')
  );
}

/**
 * Google Drive sign-in is ready if the user saved their own Google OAuth Client ID
 * (works on GitHub Pages and any domain) OR if running on an AI Studio preview origin.
 */
export function isGoogleDriveSignInConfigured(): boolean {
  return Boolean(getGoogleClientId()) || isAiStudioOrigin();
}

let firebaseAuthInstance: Auth | null = null;

function getFirebaseAuthLazy(): Auth {
  if (!firebaseAuthInstance) {
    const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    firebaseAuthInstance = getAuth(app);
  }
  return firebaseAuthInstance;
}

function createDriveProvider(auth: Auth, switchAccount = false): GoogleAuthProvider {
  const driveProvider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    driveProvider.addScope(scope);
  }
  const rememberedEmail = auth.currentUser?.email;
  if (!switchAccount && rememberedEmail) {
    driveProvider.setCustomParameters({ login_hint: rememberedEmail });
  } else {
    driveProvider.setCustomParameters({ prompt: 'select_account' });
  }
  return driveProvider;
}

let gisLoadPromise: Promise<void> | null = null;

function loadGoogleGisScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Sign-In is only available in a browser.'));
  }
  if (window.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve();
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          gisLoadPromise = null;
          reject(new Error('Could not load Google Sign-In script. Check your internet connection.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Could not load Google Sign-In script. Check your internet connection.'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

// Keep the OAuth access token strictly in memory (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedUser: DriveAccountUser | null = null;
let activeAuthMethod: 'gis' | 'firebase' | null = null;

export type DriveBrowseScope = 'my-drive' | 'shared' | 'all-pdfs';

export interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  sizeBytes: number;
  modifiedTime: string;
  ownerName: string;
}

export type DrivePdfFile = DriveItem;

export function initGoogleDriveAuth(
  onAuthChange?: (user: DriveAccountUser | null, token: string | null) => void
) {
  // On GitHub Pages / external hosts, don't auto-init Firebase Auth (GIS handles sign-in cleanly)
  if (!isAiStudioOrigin() || getGoogleClientId()) {
    onAuthChange?.(cachedUser, cachedAccessToken);
    return () => {};
  }

  try {
    const auth = getFirebaseAuthLazy();
    return onAuthStateChanged(auth, (user: User | null) => {
      if (activeAuthMethod === 'gis') return;
      if (user) {
        const mapped: DriveAccountUser = {
          email: user.email,
          displayName: user.displayName,
        };
        cachedUser = mapped;
        if (cachedAccessToken) {
          onAuthChange?.(mapped, cachedAccessToken);
        } else if (!isSigningIn) {
          onAuthChange?.(mapped, null);
        }
      } else {
        cachedAccessToken = null;
        cachedUser = null;
        onAuthChange?.(null, null);
      }
    });
  } catch {
    return () => {};
  }
}

async function fetchGoogleUserProfile(accessToken: string): Promise<DriveAccountUser> {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const info = await res.json();
      return {
        email: typeof info?.email === 'string' ? info.email : null,
        displayName: typeof info?.name === 'string' ? info.name : null,
      };
    }
  } catch {
    // non-fatal; Drive browsing still works with just the access token
  }
  return { email: null, displayName: 'Google Account' };
}

async function signInViaGis(
  clientId: string,
  switchAccount: boolean
): Promise<{ user: DriveAccountUser; accessToken: string }> {
  await loadGoogleGisScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw new Error('Google Sign-In failed to initialize. Please reload and try again.');
  }

  const accessToken = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error, token?: string) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else if (token) resolve(token);
      else reject(new Error('Google Drive access token was not returned.'));
    };

    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: GIS_SCOPES.join(' '),
      callback: (resp: GisTokenResponse) => {
        if (resp?.error) {
          if (resp.error === 'access_denied') {
            finish(new Error('Google Drive permission was denied. Please allow Drive access to browse PDFs and sync your reading progress.'));
          } else {
            finish(new Error(resp.error_description || `Google Sign-In error: ${resp.error}`));
          }
          return;
        }
        if (!resp?.access_token) {
          finish(new Error('Google Drive access token was not returned. Please try again.'));
          return;
        }
        finish(undefined, resp.access_token);
      },
      error_callback: (err: GisErrorCallbackPayload) => {
        if (err?.type === 'popup_closed') {
          finish(new Error('Sign-in popup was closed before completing. Tap Sign in with Google when ready.'));
        } else if (err?.type === 'popup_failed_to_open') {
          finish(new Error('Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.'));
        } else {
          finish(new Error(err?.message || 'Google Sign-In could not be completed. Check your OAuth Client ID and Authorized JavaScript origin.'));
        }
      },
    });

    tokenClient.requestAccessToken({
      prompt: switchAccount ? 'select_account' : 'consent',
    });
  });

  const user = await fetchGoogleUserProfile(accessToken);
  activeAuthMethod = 'gis';
  cachedAccessToken = accessToken;
  cachedUser = user;
  return { user, accessToken };
}

export async function signInWithGoogleDrive(options?: {
  switchAccount?: boolean;
}): Promise<{
  user: DriveAccountUser;
  accessToken: string;
}> {
  const customClientId = getGoogleClientId();

  // Prefer Google Identity Services whenever user configured a Client ID (works on GitHub Pages!)
  if (customClientId) {
    try {
      isSigningIn = true;
      return await signInViaGis(customClientId, Boolean(options?.switchAccount));
    } finally {
      isSigningIn = false;
    }
  }

  // On non-AI-Studio domains (like GitHub Pages) without a Client ID, guide user cleanly
  if (!isAiStudioOrigin()) {
    throw new Error(
      'Please paste your Google OAuth Client ID first so Google Drive sign-in can work on this website.'
    );
  }

  // Fallback for AI Studio preview / localhost using built-in Firebase Auth
  try {
    isSigningIn = true;
    const auth = getFirebaseAuthLazy();
    const driveProvider = createDriveProvider(auth, Boolean(options?.switchAccount));
    const result = await signInWithPopup(auth, driveProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google Drive access token was not returned. Please try signing in again.');
    }
    const mappedUser: DriveAccountUser = {
      email: result.user.email,
      displayName: result.user.displayName,
    };
    activeAuthMethod = 'firebase';
    cachedAccessToken = credential.accessToken;
    cachedUser = mappedUser;
    return { user: mappedUser, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getCachedDriveToken(): string | null {
  return cachedAccessToken;
}

export function clearCachedDriveToken(): void {
  cachedAccessToken = null;
}

export async function signOutGoogleDrive(): Promise<void> {
  const tokenToRevoke = cachedAccessToken;
  cachedAccessToken = null;
  cachedUser = null;

  if (activeAuthMethod === 'gis') {
    activeAuthMethod = null;
    if (tokenToRevoke && window.google?.accounts?.oauth2?.revoke) {
      try {
        window.google.accounts.oauth2.revoke(tokenToRevoke, () => {});
      } catch {
        // ignore revoke errors
      }
    }
    return;
  }

  activeAuthMethod = null;
  if (firebaseAuthInstance) {
    await firebaseAuthInstance.signOut();
  }
}

export class DriveAuthExpiredError extends Error {
  public readonly isUnauthorized = true;
  constructor(message = 'Your Google Drive session expired. Please sign in again.') {
    super(message);
    this.name = 'DriveAuthExpiredError';
  }
}

async function isAuthOrScopeFailure(res: Response): Promise<{ expired: boolean; message?: string }> {
  if (res.status === 401) {
    return { expired: true };
  }
  if (res.status === 403) {
    const errData = await res.clone().json().catch(() => null);
    const reason = errData?.error?.errors?.[0]?.reason;
    const status = errData?.error?.status;
    if (
      reason === 'insufficientPermissions' ||
      reason === 'authError' ||
      (status === 'PERMISSION_DENIED' && /insufficient.*scope/i.test(String(errData?.error?.message || '')))
    ) {
      return { expired: true, message: errData?.error?.message };
    }
    return { expired: false, message: errData?.error?.message };
  }
  return { expired: false };
}

export async function listDriveItems(
  accessToken: string,
  options?: {
    scope?: DriveBrowseScope;
    folderId?: string | null;
    searchQuery?: string;
    pageToken?: string;
  }
): Promise<{ items: DriveItem[]; nextPageToken: string | null }> {
  const scope: DriveBrowseScope = options?.scope || 'my-drive';
  const qTerm = options?.searchQuery?.trim() || '';
  const folderId = options?.folderId || null;

  const folderAndPdfFilter =
    "(mimeType = 'application/vnd.google-apps.folder' or mimeType = 'application/pdf' or mimeType = 'application/vnd.google-apps.shortcut')";
  const pdfOnlyFilter =
    "(mimeType = 'application/pdf' or mimeType = 'application/vnd.google-apps.shortcut')";

  const filters: string[] = ['trashed = false'];
  let useOrderBy: string | null = 'folder,name';

  if (qTerm) {
    const escaped = qTerm.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    filters.push(folderAndPdfFilter);
    filters.push(`(name contains '${escaped}' or fullText contains '${escaped}')`);
    useOrderBy = null;
  } else if (scope === 'all-pdfs') {
    filters.push(pdfOnlyFilter);
    useOrderBy = 'modifiedTime desc';
  } else if (scope === 'shared' && !folderId) {
    filters.push(folderAndPdfFilter);
    filters.push('sharedWithMe = true');
    useOrderBy = 'folder,name';
  } else {
    const targetParent = (folderId || 'root').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    filters.push(`'${targetParent}' in parents`);
    filters.push(folderAndPdfFilter);
    useOrderBy = 'folder,name';
  }

  const params = new URLSearchParams({
    q: filters.join(' and '),
    fields:
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,owners(displayName),shortcutDetails(targetId,targetMimeType))',
    pageSize: qTerm ? '50' : '60',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  if (useOrderBy) {
    params.set('orderBy', useOrderBy);
  }
  if (options?.pageToken) {
    params.set('pageToken', options.pageToken);
  }

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401 || res.status === 403) {
    const check = await isAuthOrScopeFailure(res);
    if (check.expired) {
      cachedAccessToken = null;
      throw new DriveAuthExpiredError();
    }
    throw new Error(check.message || `Google Drive denied access (${res.status}).`);
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error?.message || `Could not browse Google Drive (${res.status})`);
  }

  const data = await res.json();
  const rawFiles = Array.isArray(data.files) ? data.files : [];
  const items: DriveItem[] = [];
  const seenIds = new Set<string>();

  for (const f of rawFiles) {
    let id = String(f.id || '');
    let mimeType = String(f.mimeType || '');

    if (mimeType === 'application/vnd.google-apps.shortcut') {
      const targetId = f.shortcutDetails?.targetId;
      const targetMimeType = f.shortcutDetails?.targetMimeType;
      if (!targetId || !targetMimeType) continue;
      id = String(targetId);
      mimeType = String(targetMimeType);
    }

    const isFolder = mimeType === 'application/vnd.google-apps.folder';
    const isPdf = mimeType === 'application/pdf';

    if (scope === 'all-pdfs' && !qTerm && !isPdf) continue;
    if (!isFolder && !isPdf) continue;
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    items.push({
      id,
      name: String(f.name || (isFolder ? 'Untitled Folder' : 'Untitled.pdf')),
      mimeType,
      isFolder,
      sizeBytes: Number(f.size || 0),
      modifiedTime: String(f.modifiedTime || ''),
      ownerName: String(f.owners?.[0]?.displayName || ''),
    });
  }

  if (qTerm) {
    const needle = qTerm.toLowerCase();
    items.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      const aNameHit = a.name.toLowerCase().includes(needle) ? 0 : 1;
      const bNameHit = b.name.toLowerCase().includes(needle) ? 0 : 1;
      if (aNameHit !== bNameHit) return aNameHit - bNameHit;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  } else if (scope !== 'all-pdfs') {
    items.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  }

  return {
    items,
    nextPageToken: typeof data.nextPageToken === 'string' ? data.nextPageToken : null,
  };
}

export async function downloadDrivePdfFile(
  accessToken: string,
  file: DriveItem,
  onProgress?: (percent: number) => void
): Promise<File> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    file.id
  )}?alt=media&supportsAllDrives=true`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401 || res.status === 403) {
    const check = await isAuthOrScopeFailure(res);
    if (check.expired) {
      cachedAccessToken = null;
      throw new DriveAuthExpiredError();
    }
    throw new Error(check.message || `You do not have permission to download "${file.name}".`);
  }

  if (!res.ok) {
    throw new Error(`Could not download "${file.name}" from Google Drive (${res.status}).`);
  }

  const totalBytes = Number(res.headers.get('content-length') || file.sizeBytes || 0);
  let blob: Blob;

  if (res.body && totalBytes > 0) {
    const reader = res.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let loaded = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const copy = new Uint8Array(new ArrayBuffer(value.byteLength));
        copy.set(value);
        chunks.push(copy);
        loaded += value.byteLength;
        const pct = Math.min(99, Math.round((loaded / totalBytes) * 100));
        onProgress?.(pct);
      }
    }
    onProgress?.(100);
    blob = new Blob(chunks, { type: 'application/pdf' });
  } else {
    onProgress?.(40);
    blob = await res.blob();
    onProgress?.(100);
  }

  const fileName = file.name.toLowerCase().endsWith('.pdf') ? file.name : `${file.name}.pdf`;
  return new File([blob], fileName, { type: 'application/pdf' });
}

export async function downloadDrivePdfById(
  accessToken: string,
  driveFileId: string,
  fileName: string,
  onProgress?: (percent: number) => void
): Promise<File> {
  return downloadDrivePdfFile(
    accessToken,
    {
      id: driveFileId,
      name: fileName,
      mimeType: 'application/pdf',
      isFolder: false,
      sizeBytes: 0,
      modifiedTime: '',
      ownerName: '',
    },
    onProgress
  );
}

// ============================================================================
// Cross-Device Reading Sync (Google Drive hidden appDataFolder)
// ============================================================================

const SYNC_FILE_NAME = 'kahaanibaaz-reading-sync-v1.json';

export interface SyncedBookProgress {
  bookKey: string;
  title: string;
  fileName: string;
  fileSize: number;
  driveFileId?: string;
  pageNumber: number;
  paragraphIndex: number;
  sentenceIndex?: number;
  language: 'en' | 'hi';
  voice: string;
  speed: number;
  updatedAt: number;
}

export interface DriveSyncState {
  version: 1;
  updatedAt: number;
  settings: {
    language: 'en' | 'hi';
    voice: string;
    speed: number;
    updatedAt: number;
  };
  lastBookKey?: string;
  books: Record<string, SyncedBookProgress>;
}

export function buildBookSyncKey(
  fileName: string,
  fileSize?: number,
  driveFileId?: string
): string {
  if (driveFileId) {
    return `drive:${driveFileId}`;
  }
  const normalizedName = fileName.trim().toLowerCase();
  const safeSize = Number.isFinite(fileSize) && (fileSize || 0) > 0 ? Math.floor(fileSize!) : 0;
  return `file:${normalizedName}:${safeSize}`;
}

export async function loadDriveSyncState(accessToken: string): Promise<{
  fileId: string | null;
  state: DriveSyncState | null;
}> {
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    q: `name = '${SYNC_FILE_NAME}' and trashed = false`,
    fields: 'files(id,modifiedTime)',
    orderBy: 'modifiedTime desc',
    pageSize: '1',
  });

  const listRes = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (listRes.status === 401 || listRes.status === 403) {
    const check = await isAuthOrScopeFailure(listRes);
    if (check.expired) {
      cachedAccessToken = null;
      throw new DriveAuthExpiredError(
        'Please sign in to Google Drive again to enable reading progress sync.'
      );
    }
    throw new Error(check.message || `Could not access Drive sync data (${listRes.status}).`);
  }

  if (!listRes.ok) {
    throw new Error(`Could not check Google Drive sync data (${listRes.status}).`);
  }

  const listData = await listRes.json();
  const fileId: string | null = listData?.files?.[0]?.id ? String(listData.files[0].id) : null;
  if (!fileId) {
    return { fileId: null, state: null };
  }

  const contentRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (contentRes.status === 401 || contentRes.status === 403) {
    const check = await isAuthOrScopeFailure(contentRes);
    if (check.expired) {
      cachedAccessToken = null;
      throw new DriveAuthExpiredError();
    }
    throw new Error(check.message || `Could not read Drive sync file (${contentRes.status}).`);
  }

  if (!contentRes.ok) {
    return { fileId, state: null };
  }

  try {
    const parsed = (await contentRes.json()) as DriveSyncState;
    if (parsed && typeof parsed === 'object' && parsed.version === 1 && parsed.books) {
      return { fileId, state: parsed };
    }
    return { fileId, state: null };
  } catch {
    return { fileId, state: null };
  }
}

export async function saveDriveSyncState(
  accessToken: string,
  state: DriveSyncState,
  existingFileId?: string | null
): Promise<string> {
  const payload = JSON.stringify(state);

  if (existingFileId) {
    const patchRes = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
        existingFileId
      )}?uploadType=media&fields=id`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: payload,
      }
    );

    if (patchRes.ok) {
      const data = await patchRes.json().catch(() => ({}));
      return String(data?.id || existingFileId);
    }

    if (patchRes.status === 401 || patchRes.status === 403) {
      const check = await isAuthOrScopeFailure(patchRes);
      if (check.expired) {
        cachedAccessToken = null;
        throw new DriveAuthExpiredError(
          'Please sign in to Google Drive again to save your reading progress.'
        );
      }
      throw new Error(check.message || `Could not update Drive sync data (${patchRes.status}).`);
    }

    // If 404 (file removed externally), fall through to creating a fresh sync file
    if (patchRes.status !== 404) {
      throw new Error(`Could not update Google Drive sync data (${patchRes.status}).`);
    }
  }

  const boundary = `kahaanibaaz_sync_${Date.now()}`;
  const metadata = JSON.stringify({
    name: SYNC_FILE_NAME,
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  });
  const multipartBody = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    metadata,
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    payload,
    `--${boundary}--`,
  ].join('\r\n');

  const createRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    }
  );

  if (createRes.status === 401 || createRes.status === 403) {
    const check = await isAuthOrScopeFailure(createRes);
    if (check.expired) {
      cachedAccessToken = null;
      throw new DriveAuthExpiredError(
        'Please sign in to Google Drive again to save your reading progress.'
      );
    }
    throw new Error(check.message || `Could not create Drive sync file (${createRes.status}).`);
  }

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Could not save reading sync to Google Drive (${createRes.status}): ${errText.slice(0, 120)}`);
  }

  const created = await createRes.json();
  return String(created?.id || '');
}

