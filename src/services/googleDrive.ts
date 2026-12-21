import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

function createDriveProvider(switchAccount = false): GoogleAuthProvider {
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

// Keep the OAuth access token strictly in memory (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;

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
  onAuthChange?: (user: User | null, token: string | null) => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthChange?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        // Firebase remembers the user across reloads, but the in-memory OAuth token
        // is cleared on reload for security and needs a quick reconnect.
        onAuthChange?.(user, null);
      }
    } else {
      cachedAccessToken = null;
      onAuthChange?.(null, null);
    }
  });
}

export async function signInWithGoogleDrive(options?: {
  switchAccount?: boolean;
}): Promise<{
  user: User;
  accessToken: string;
}> {
  try {
    isSigningIn = true;
    const driveProvider = createDriveProvider(Boolean(options?.switchAccount));
    const result = await signInWithPopup(auth, driveProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google Drive access token was not returned. Please try signing in again.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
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
  cachedAccessToken = null;
  await auth.signOut();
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
    // Google Drive API v3 does not allow orderBy together with fullText queries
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
    // Ensure folders always stay cleanly grouped above PDFs (even for folder shortcuts)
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
