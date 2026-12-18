import React from 'react';
import { Home, Library, Search } from 'lucide-react';
import type { AppView } from '../types';

interface BottomNavProps {
  view: AppView;
  onNavigate: (view: AppView) => void;
}

export const BottomNav: React.FC<BottomNavProps> = ({ view, onNavigate }) => {
  const isLibrary =
    view.kind === 'library' || view.kind === 'liked' || view.kind === 'playlist';

  return (
    <nav className="md:hidden shrink-0 h-14 bg-black border-t border-white/[0.1] grid grid-cols-3 items-center select-none z-30">
      <button
        onClick={() => onNavigate({ kind: 'home' })}
        className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition-colors ${
          view.kind === 'home' ? 'text-white' : 'text-[#8e8e8e]'
        }`}
      >
        <Home size={20} strokeWidth={view.kind === 'home' ? 2.3 : 1.7} />
        <span className="text-[10px] font-medium">Home</span>
      </button>

      <button
        onClick={() => onNavigate({ kind: 'search' })}
        className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition-colors ${
          view.kind === 'search' ? 'text-white' : 'text-[#8e8e8e]'
        }`}
      >
        <Search size={20} strokeWidth={view.kind === 'search' ? 2.3 : 1.7} />
        <span className="text-[10px] font-medium">Search</span>
      </button>

      <button
        onClick={() => onNavigate({ kind: 'library' })}
        className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition-colors ${
          isLibrary ? 'text-white' : 'text-[#8e8e8e]'
        }`}
      >
        <Library size={20} strokeWidth={isLibrary ? 2.3 : 1.7} />
        <span className="text-[10px] font-medium">Library</span>
      </button>
    </nav>
  );
};
