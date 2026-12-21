import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/usePWAInstall';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 lg:bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-[#262A33] dark:bg-[#3B302B] border border-[#4A3D36] px-3.5 py-2 text-xs font-medium text-[#FFF7F0] shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 text-[#F07A9E] shrink-0" />
      <span>Offline — Cached books & audio remain available</span>
    </div>
  );
};
