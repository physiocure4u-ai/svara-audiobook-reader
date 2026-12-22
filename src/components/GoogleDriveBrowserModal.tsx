import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  FileUp,
  Folder,
  HardDrive,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react';
import {
  downloadDrivePdfFile,
  DriveAuthExpiredError,
  isGoogleDriveSignInConfigured,
  listDriveItems,
  type DriveAccountUser,
  type DriveBrowseScope,
  type DriveItem,
} from '../services/googleDrive';
import {
  getGoogleClientId,
  setGoogleClientId,
  subscribeGoogleClientIdChange,
} from '../services/apiKeyStore';

interface GoogleDriveBrowserModalProps {
  open: boolean;
  user: DriveAccountUser | null;
  accessToken: string | null;
  isSigningIn: boolean;
  authError: string | null;
  onClose: () => void;
  onSignIn: (switchAccount?: boolean) => Promise<void>;
  onSignOut: () => Promise<void>;
  onAuthExpired: () => void;
  onOpenLocalPicker: () => void;
  onFileDownloaded: (file: File, driveFileId: string) => void;
}

interface FolderCrumb {
  id: string;
  name: string;
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function GoogleDriveBrowserModal({
  open,
  user,
  accessToken,
  isSigningIn,
  authError,
  onClose,
  onSignIn,
  onSignOut,
  onAuthExpired,
  onOpenLocalPicker,
  onFileDownloaded,
}: GoogleDriveBrowserModalProps) {
  const [scope, setScope] = useState<DriveBrowseScope>('my-drive');
  const [folderPath, setFolderPath] = useState<FolderCrumb[]>([]);
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [items, setItems] = useState<DriveItem[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadPercent, setDownloadPercent] = useState<number>(0);
  const [clientIdInput, setClientIdInput] = useState<string>(() => getGoogleClientId());
  const [driveConfigured, setDriveConfigured] = useState<boolean>(() =>
    isGoogleDriveSignInConfigured()
  );
  const [editingClientId, setEditingClientId] = useState<boolean>(false);
  const [copiedOrigin, setCopiedOrigin] = useState<boolean>(false);

  const requestSeqRef = useRef(0);

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  useEffect(() => {
    const sync = () => {
      setClientIdInput(getGoogleClientId());
      setDriveConfigured(isGoogleDriveSignInConfigured());
    };
    const unsub = subscribeGoogleClientIdChange(sync);
    window.addEventListener('storage', sync);
    return () => {
      unsub();
      window.removeEventListener('storage', sync);
    };
  }, []);

  const currentFolderId = folderPath.length > 0 ? folderPath[folderPath.length - 1].id : null;

  // Live debounced search so typing immediately picks up matching folders & PDFs
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setActiveQuery(searchInput.trim());
    }, 320);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const fetchItems = useCallback(
    async (
      targetScope: DriveBrowseScope,
      targetFolderId: string | null,
      query: string,
      pageToken?: string
    ) => {
      if (!accessToken) return;
      const reqId = ++requestSeqRef.current;

      if (pageToken) setLoadingMore(true);
      else setLoadingList(true);
      setListError(null);

      try {
        const res = await listDriveItems(accessToken, {
          scope: targetScope,
          folderId: query ? null : targetFolderId,
          searchQuery: query,
          pageToken,
        });
        if (reqId !== requestSeqRef.current) return;

        if (pageToken) {
          setItems((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            const merged = [...prev];
            for (const item of res.items) {
              if (!seen.has(item.id)) {
                seen.add(item.id);
                merged.push(item);
              }
            }
            return merged;
          });
        } else {
          setItems(res.items);
        }
        setNextPageToken(res.nextPageToken);
      } catch (err: any) {
        if (reqId !== requestSeqRef.current) return;
        if (err instanceof DriveAuthExpiredError || err?.isUnauthorized) {
          onAuthExpired();
          setListError('Your Google Drive session expired. Please reconnect.');
        } else {
          setListError(err?.message || 'Could not load folders and PDFs from Google Drive.');
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoadingList(false);
          setLoadingMore(false);
        }
      }
    },
    [accessToken, onAuthExpired]
  );

  useEffect(() => {
    if (open && accessToken) {
      void fetchItems(scope, currentFolderId, activeQuery);
    }
  }, [open, accessToken, scope, currentFolderId, activeQuery, fetchItems]);

  if (!open) return null;

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setActiveQuery(searchInput.trim());
  };

  const handleClearSearch = () => {
    setSearchInput('');
    setActiveQuery('');
  };

  const handleSwitchScope = (nextScope: DriveBrowseScope) => {
    setScope(nextScope);
    setFolderPath([]);
    setSearchInput('');
    setActiveQuery('');
  };

  const handleOpenFolder = (folder: DriveItem) => {
    if (downloadingId) return;
    if (activeQuery) {
      // Opening a folder from search results jumps straight into that folder
      setSearchInput('');
      setActiveQuery('');
      if (scope === 'all-pdfs') {
        setScope('my-drive');
      }
      setFolderPath([{ id: folder.id, name: folder.name }]);
    } else {
      setFolderPath((prev) => [...prev, { id: folder.id, name: folder.name }]);
    }
  };

  const handleNavigateBreadcrumb = (index: number) => {
    if (index < 0) {
      setFolderPath([]);
    } else {
      setFolderPath((prev) => prev.slice(0, index + 1));
    }
  };

  const handleGoUp = () => {
    setFolderPath((prev) => prev.slice(0, -1));
  };

  const handleSelectDriveFile = async (driveFile: DriveItem) => {
    if (!accessToken || downloadingId || driveFile.isFolder) return;
    setDownloadingId(driveFile.id);
    setDownloadPercent(5);
    setListError(null);
    try {
      const pdfFile = await downloadDrivePdfFile(accessToken, driveFile, (pct) =>
        setDownloadPercent(pct)
      );
      setDownloadingId(null);
      onClose();
      onFileDownloaded(pdfFile, driveFile.id);
    } catch (err: any) {
      setDownloadingId(null);
      if (err instanceof DriveAuthExpiredError || err?.isUnauthorized) {
        onAuthExpired();
        setListError('Your Google Drive session expired. Please reconnect.');
      } else {
        setListError(err?.message || 'Could not download that PDF from Google Drive.');
      }
    }
  };

  const rootLabel = scope === 'shared' ? 'Shared with me' : 'My Drive';
  const folderCount = items.filter((i) => i.isFolder).length;
  const pdfCount = items.length - folderCount;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[#1A1513]/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Open PDF from Google Drive or Device"
    >
      <div className="w-full max-w-2xl max-h-[88vh] rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EAD7C6] dark:border-[#3B302B] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <HardDrive className="w-5 h-5 text-[#990F3D] dark:text-[#F07A9E] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-serif text-lg font-semibold text-[#1A1817] dark:text-[#FFF1E5] truncate">
                Open a Book
              </h2>
              <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] truncate">
                Browse Google Drive folders or choose a local PDF
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#4A433E] dark:text-[#D2C4B8] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
          {!accessToken ? (
            /* Signed-out or Reload-Reconnect Google Drive Screen */
            <div className="space-y-5">
              {!driveConfigured || editingClientId ? (
                <div className="rounded-2xl border border-[#E3CCB8] dark:border-[#3B302B] bg-[#FFF1E5] dark:bg-[#1A1513] p-5 sm:p-6 space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center shrink-0">
                      <HardDrive className="w-5 h-5 text-[#990F3D] dark:text-[#F07A9E]" />
                    </div>
                    <div>
                      <h3 className="font-serif text-lg font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                        Connect Google Drive on This Website
                      </h3>
                      <p className="text-xs sm:text-sm text-[#4D4744] dark:text-[#C9B7A8] mt-0.5 leading-relaxed">
                        Because this site is hosted on your own GitHub Pages address, Google asks
                        for a free personal <strong>Google OAuth Client ID</strong> (one-time setup,
                        saved only in this browser).
                      </p>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-4 space-y-2.5 text-xs text-[#4D4744] dark:text-[#C9B7A8]">
                    <p className="font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                      Quick 4-step setup:
                    </p>
                    <ol className="list-decimal list-inside space-y-1.5 leading-relaxed">
                      <li>
                        Open{' '}
                        <a
                          href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#990F3D] dark:text-[#F07A9E] font-medium underline underline-offset-2 inline-flex items-center gap-0.5"
                        >
                          Google Drive API
                          <ExternalLink className="w-3 h-3" />
                        </a>{' '}
                        and click <strong>Enable</strong>.
                      </li>
                      <li>
                        Go to{' '}
                        <a
                          href="https://console.cloud.google.com/apis/credentials"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#990F3D] dark:text-[#F07A9E] font-medium underline underline-offset-2 inline-flex items-center gap-0.5"
                        >
                          Credentials
                          <ExternalLink className="w-3 h-3" />
                        </a>{' '}
                        → <strong>Create Credentials → OAuth client ID → Web application</strong>.
                      </li>
                      <li>
                        Under <strong>Authorized JavaScript origins</strong>, add this exact URL:
                        <div className="mt-1.5 flex items-center gap-2">
                          <code className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] font-mono text-[11px] text-[#1A1817] dark:text-[#FFF1E5] truncate">
                            {currentOrigin}
                          </code>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(currentOrigin);
                              setCopiedOrigin(true);
                              setTimeout(() => setCopiedOrigin(false), 1800);
                            }}
                            className="min-h-[32px] px-2.5 rounded-lg border border-[#D4BCA7] dark:border-[#4A3D36] bg-[#FFF1E5] dark:bg-[#1A1513] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5] text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            {copiedOrigin ? (
                              <>
                                <Check className="w-3 h-3 text-[#186A3B]" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                Copy
                              </>
                            )}
                          </button>
                        </div>
                      </li>
                      <li>
                        Under <strong>OAuth consent screen → Audience</strong>, add your Gmail as a{' '}
                        <strong>Test user</strong>, then paste your Client ID below.
                      </li>
                    </ol>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      setGoogleClientId(clientIdInput);
                      setEditingClientId(false);
                    }}
                    className="space-y-2.5"
                  >
                    <label
                      htmlFor="modal-google-client-id"
                      className="block text-xs font-semibold text-[#1A1817] dark:text-[#FFF1E5]"
                    >
                      Google OAuth Client ID
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        id="modal-google-client-id"
                        type="text"
                        value={clientIdInput}
                        onChange={(e) => setClientIdInput(e.target.value)}
                        placeholder="xxxx-xxxx.apps.googleusercontent.com"
                        autoComplete="off"
                        spellCheck={false}
                        className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#D8C1AD] dark:border-[#4A3D36] text-xs font-mono text-[#1A1817] dark:text-[#FFF1E5] placeholder:font-sans placeholder:text-[#8A7E76] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
                      />
                      <button
                        type="submit"
                        disabled={!clientIdInput.trim()}
                        className="min-h-[42px] px-4 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] text-[#FFF7F0] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        Save &amp; Continue
                      </button>
                      {editingClientId && (
                        <button
                          type="button"
                          onClick={() => setEditingClientId(false)}
                          className="min-h-[42px] px-3.5 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] text-xs font-medium text-[#4D4744] dark:text-[#C9B7A8] cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </form>
                </div>
              ) : (
                <div className="rounded-2xl border border-[#E3CCB8] dark:border-[#3B302B] bg-[#FFF1E5] dark:bg-[#1A1513] p-6 text-center space-y-4">
                  <div className="w-12 h-12 mx-auto rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center shadow-xs">
                    <HardDrive className="w-6 h-6 text-[#990F3D] dark:text-[#F07A9E]" />
                  </div>
                  <div className="space-y-1.5 max-w-md mx-auto">
                    <h3 className="font-serif text-lg font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                      {user ? 'Reconnect Google Drive' : 'Connect Google Drive'}
                    </h3>
                    {user ? (
                      <p className="text-xs sm:text-sm text-[#4D4744] dark:text-[#C9B7A8] leading-relaxed">
                        Signed in as{' '}
                        <span className="font-medium text-[#1A1817] dark:text-[#FFF1E5]">
                          {user.email || user.displayName}
                        </span>
                        . For security, Google refreshes Drive access after a page reload.
                      </p>
                    ) : (
                      <p className="text-xs sm:text-sm text-[#3A3430] dark:text-[#DFD2C7] leading-relaxed">
                        Sign in with Google to browse your Drive folders, open PDF books, and sync
                        your reading spot across devices.
                      </p>
                    )}
                  </div>

                  {authError && (
                    <p className="text-xs text-[#B91C1C] dark:text-red-400 max-w-md mx-auto">
                      {authError}
                    </p>
                  )}

                  <div className="flex flex-col items-center gap-2.5 pt-1">
                    {/* Official Google Sign-In Button Styling */}
                    <button
                      type="button"
                      disabled={isSigningIn}
                      onClick={() => void onSignIn(false)}
                      className="inline-flex items-center justify-center gap-3 min-h-[46px] px-5 py-2.5 rounded-full bg-white hover:bg-[#FAF5F0] text-[#1f1f1f] border border-[#747775] shadow-xs text-sm font-medium transition-colors cursor-pointer disabled:opacity-60"
                    >
                      {isSigningIn ? (
                        <Loader2 className="w-5 h-5 animate-spin text-[#4285F4]" />
                      ) : (
                        <svg
                          version="1.1"
                          xmlns="http://www.w3.org/2000/svg"
                          viewBox="0 0 48 48"
                          className="w-5 h-5 shrink-0 block"
                          aria-hidden="true"
                        >
                          <path
                            fill="#EA4335"
                            d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                          />
                          <path
                            fill="#4285F4"
                            d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                          />
                          <path
                            fill="#34A853"
                            d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                          />
                          <path fill="none" d="M0 0h48v48H0z" />
                        </svg>
                      )}
                      <span>
                        {isSigningIn
                          ? 'Connecting...'
                          : user
                            ? 'Continue with Google'
                            : 'Sign in with Google'}
                      </span>
                    </button>

                    <div className="flex flex-wrap items-center justify-center gap-4">
                      {user && (
                        <button
                          type="button"
                          disabled={isSigningIn}
                          onClick={() => void onSignIn(true)}
                          className="text-xs font-medium text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#990F3D] dark:hover:text-[#F07A9E] underline underline-offset-2 cursor-pointer disabled:opacity-50"
                        >
                          Use another Google account
                        </button>
                      )}
                      {getGoogleClientId() && (
                        <button
                          type="button"
                          onClick={() => setEditingClientId(true)}
                          className="text-xs text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#990F3D] dark:hover:text-[#F07A9E] underline underline-offset-2 cursor-pointer"
                        >
                          Change OAuth Client ID
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-1 border-t border-[#EAD7C6] dark:border-[#3B302B]">
                <span className="text-xs text-[#4A433E] dark:text-[#D2C4B8]">
                  Or open a PDF stored directly on your device
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenLocalPicker();
                  }}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <FileUp className="w-4 h-4" />
                  Choose Local PDF
                </button>
              </div>
            </div>
          ) : (
            /* Signed-in Live Google Drive Folder & PDF Explorer */
            <div className="space-y-3.5">
              {/* Connected Account Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="text-[#4D4744] dark:text-[#C9B7A8] truncate">
                  Signed in as{' '}
                  <span className="font-medium text-[#1A1817] dark:text-[#FFF1E5]">
                    {user?.email || user?.displayName || 'Google Account'}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void fetchItems(scope, currentFolderId, activeQuery)}
                    disabled={loadingList}
                    className="min-h-[34px] px-2.5 rounded-lg border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#33302E] dark:text-[#E6D6C8] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                  <button
                    type="button"
                    onClick={() => void onSignOut()}
                    className="min-h-[34px] px-2.5 rounded-lg border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#66605C] dark:text-[#B8A89B] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign out
                  </button>
                </div>
              </div>

              {/* Drive Location Tabs */}
              <div
                className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F2DFCE] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B]"
                role="tablist"
                aria-label="Google Drive sections"
              >
                {(
                  [
                    { id: 'my-drive', label: 'My Drive', Icon: HardDrive },
                    { id: 'shared', label: 'Shared with me', Icon: Users },
                    { id: 'all-pdfs', label: 'All PDFs', Icon: FileText },
                  ] as const
                ).map(({ id, label, Icon }) => {
                  const active = scope === id && !activeQuery;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => handleSwitchScope(id)}
                      className={`min-h-[38px] px-2.5 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#FFF7F0] dark:bg-[#2B221F] text-[#990F3D] dark:text-[#F07A9E] shadow-xs border border-[#DFC7B2] dark:border-[#4A3D36]'
                          : 'text-[#4D4744] dark:text-[#B8A89B] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Live Search Bar */}
              <form onSubmit={handleSearchSubmit} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#807771] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search folders or PDF books across Drive..."
                    className="w-full min-h-[42px] pl-9 pr-9 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-sm text-[#1A1817] dark:text-[#FFF1E5] placeholder:text-[#8A7E76] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
                  />
                  {searchInput && (
                    <button
                      type="button"
                      onClick={handleClearSearch}
                      aria-label="Clear search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-[#807771] hover:text-[#1A1817] dark:hover:text-[#FFF1E5] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <button
                  type="submit"
                  className="min-h-[42px] px-4 rounded-xl bg-[#262A33] hover:bg-[#17191F] dark:bg-[#FFF1E5] dark:hover:bg-[#F2DFCE] text-[#FFF7F0] dark:text-[#1A1817] text-xs font-medium cursor-pointer shrink-0"
                >
                  Search
                </button>
              </form>

              {/* Folder Breadcrumb Trail or Active Search Banner */}
              {activeQuery ? (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#F2DFCE]/70 dark:bg-[#1D1715] border border-[#E3CCB8] dark:border-[#3B302B] text-xs">
                  <span className="text-[#4D4744] dark:text-[#C9B7A8] truncate">
                    Searching all Drive for{' '}
                    <span className="font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                      "{activeQuery}"
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    className="text-[#990F3D] dark:text-[#F07A9E] font-medium hover:underline shrink-0 cursor-pointer"
                  >
                    Clear search
                  </button>
                </div>
              ) : scope !== 'all-pdfs' ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B]">
                  <div className="flex items-center gap-1 min-w-0 overflow-x-auto text-xs">
                    {folderPath.length > 0 && (
                      <button
                        type="button"
                        onClick={handleGoUp}
                        aria-label="Go up one folder"
                        className="min-h-[30px] min-w-[30px] mr-1 rounded-lg hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#4D4744] dark:text-[#C9B7A8] inline-flex items-center justify-center shrink-0 cursor-pointer"
                      >
                        <ArrowLeft className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleNavigateBreadcrumb(-1)}
                      className={`px-1.5 py-1 rounded-md whitespace-nowrap cursor-pointer ${
                        folderPath.length === 0
                          ? 'font-semibold text-[#1A1817] dark:text-[#FFF1E5]'
                          : 'text-[#66605C] dark:text-[#B8A89B] hover:text-[#990F3D] dark:hover:text-[#F07A9E]'
                      }`}
                    >
                      {rootLabel}
                    </button>
                    {folderPath.map((crumb, idx) => {
                      const isLast = idx === folderPath.length - 1;
                      return (
                        <React.Fragment key={`${crumb.id}-${idx}`}>
                          <ChevronRight className="w-3.5 h-3.5 text-[#9C8F85] shrink-0" />
                          <button
                            type="button"
                            onClick={() => handleNavigateBreadcrumb(idx)}
                            className={`px-1.5 py-1 rounded-md truncate max-w-[160px] cursor-pointer ${
                              isLast
                                ? 'font-semibold text-[#1A1817] dark:text-[#FFF1E5]'
                                : 'text-[#66605C] dark:text-[#B8A89B] hover:text-[#990F3D] dark:hover:text-[#F07A9E]'
                            }`}
                          >
                            {crumb.name}
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </div>
                  {!loadingList && items.length > 0 && (
                    <span className="text-[11px] text-[#7A6F67] dark:text-[#9E8F83] whitespace-nowrap shrink-0 pr-1">
                      {[
                        folderCount > 0 ? `${folderCount} ${folderCount === 1 ? 'folder' : 'folders'}` : '',
                        pdfCount > 0 ? `${pdfCount} ${pdfCount === 1 ? 'PDF' : 'PDFs'}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </div>
              ) : null}

              {listError && (
                <div className="rounded-xl p-3 bg-[#FCE8E6] dark:bg-red-950/35 border border-[#E6B8B3] dark:border-red-900/50 text-xs text-[#8A1C1C] dark:text-red-300 flex items-center justify-between gap-2">
                  <span>{listError}</span>
                  <button
                    type="button"
                    onClick={() => void fetchItems(scope, currentFolderId, activeQuery)}
                    className="font-medium underline shrink-0 cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}

              {/* Live Drive Folders & PDF List */}
              {loadingList ? (
                <div className="space-y-2 py-1">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div
                      key={i}
                      className="h-14 rounded-xl bg-[#F2DFCE] dark:bg-[#312824] animate-pulse"
                    />
                  ))}
                </div>
              ) : items.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <p className="text-sm font-medium text-[#33302E] dark:text-[#E6D6C8]">
                    {activeQuery
                      ? `No folders or PDFs found matching "${activeQuery}"`
                      : folderPath.length > 0
                        ? 'No subfolders or PDF books in this folder'
                        : scope === 'shared'
                          ? 'No shared folders or PDFs found'
                          : 'No folders or PDFs found here'}
                  </p>
                  <p className="text-xs text-[#66605C] dark:text-[#B8A89B]">
                    {folderPath.length > 0
                      ? 'Go back to browse another folder or search across all of Drive.'
                      : 'Try switching tabs above or choosing a PDF stored on your device.'}
                  </p>
                  {folderPath.length > 0 && !activeQuery && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={handleGoUp}
                        className="min-h-[38px] px-3.5 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        Back to previous folder
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {items.map((item) => {
                    if (item.isFolder) {
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleOpenFolder(item)}
                          disabled={Boolean(downloadingId)}
                          className="w-full text-left rounded-xl border border-[#E3CCB8] dark:border-[#3B302B] bg-[#FFF1E5]/70 hover:bg-[#F2DFCE] dark:bg-[#1D1715] dark:hover:bg-[#2B221F] px-3.5 py-3 flex items-center justify-between gap-3 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-lg bg-[#F2DFCE] dark:bg-[#2E2420] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
                              <Folder className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#1A1817] dark:text-[#FFF1E5] truncate">
                                {item.name}
                              </p>
                              <p className="text-[11px] text-[#4A433E] dark:text-[#D2C4B8]">
                                Folder{item.modifiedTime ? ` · ${formatDate(item.modifiedTime)}` : ''}
                              </p>
                            </div>
                          </div>
                          <ChevronRight className="w-4 h-4 text-[#4A433E] dark:text-[#D2C4B8] shrink-0" />
                        </button>
                      );
                    }

                    const isDownloading = downloadingId === item.id;
                    const meta = [formatFileSize(item.sizeBytes), formatDate(item.modifiedTime)]
                      .filter(Boolean)
                      .join(' · ');

                    return (
                      <div
                        key={item.id}
                        className="rounded-xl border border-[#E3CCB8] dark:border-[#3B302B] bg-[#FFF7F0] dark:bg-[#221B18] px-3.5 py-3 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-lg bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
                            <FileText className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[#1A1817] dark:text-[#FFF1E5] truncate">
                              {item.name}
                            </p>
                            {meta && (
                              <p className="text-[11px] font-mono tabular-nums text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
                                {meta}
                              </p>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={Boolean(downloadingId)}
                          onClick={() => void handleSelectDriveFile(item)}
                          className="min-h-[38px] px-3.5 py-2 rounded-lg bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          {isDownloading ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>{downloadPercent}%</span>
                            </>
                          ) : (
                            <span>Open Book</span>
                          )}
                        </button>
                      </div>
                    );
                  })}

                  {nextPageToken && (
                    <div className="pt-2 flex justify-center">
                      <button
                        type="button"
                        disabled={loadingMore}
                        onClick={() =>
                          void fetchItems(scope, currentFolderId, activeQuery, nextPageToken)
                        }
                        className="min-h-[40px] px-4 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] text-xs font-medium text-[#33302E] dark:text-[#E6D6C8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] inline-flex items-center gap-2 cursor-pointer"
                      >
                        {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Load more
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Local Device Alternative Footer */}
              <div className="flex items-center justify-between gap-3 pt-3 border-t border-[#EAD7C6] dark:border-[#3B302B]">
                <span className="text-xs text-[#4A433E] dark:text-[#D2C4B8]">
                  Prefer a file saved on your phone or computer?
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenLocalPicker();
                  }}
                  className="min-h-[40px] px-3.5 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  Choose Local PDF
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
