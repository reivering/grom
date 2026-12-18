import React from 'react';
import { Home, Library, Plus, Search } from 'lucide-react';
import type { AppView } from '../types';

interface BottomNavProps {
  view: AppView;
  onNavigate: (view: AppView) => void;
  onCreate: () => void;
}

export const BottomNav: React.FC<BottomNavProps> = ({ view, onNavigate, onCreate }) => {
  const isLibrary =
    view.kind === 'library' ||
    view.kind === 'liked' ||
    view.kind === 'playlist' ||
    view.kind === 'local';
  const isSearch = view.kind === 'search';
  const isHome = !isLibrary && !isSearch;

  const item = (
    active: boolean,
    label: string,
    icon: React.ReactNode,
    onClick: () => void
  ) => (
    <button
      onClick={onClick}
      className={`flex flex-col items-center justify-center gap-1 pt-2 pb-1.5 active:scale-95 transition-transform ${
        active ? 'text-white' : 'text-[#a7a7a7]'
      }`}
    >
      {icon}
      <span className={`text-[10.5px] ${active ? 'font-semibold' : 'font-medium'}`}>{label}</span>
    </button>
  );

  return (
    <nav className="grid grid-cols-4 items-end select-none bg-gradient-to-t from-black via-black/95 to-black/0 pt-6">
      {item(
        isHome,
        'Home',
        <Home size={24} strokeWidth={isHome ? 2.4 : 1.8} fill={isHome ? 'currentColor' : 'none'} />,
        () => onNavigate({ kind: 'home' })
      )}
      {item(
        isSearch,
        'Search',
        <Search size={24} strokeWidth={isSearch ? 2.8 : 1.8} />,
        () => onNavigate({ kind: 'search' })
      )}
      {item(
        isLibrary,
        'Your Library',
        <Library size={24} strokeWidth={isLibrary ? 2.6 : 1.8} />,
        () => onNavigate({ kind: 'library' })
      )}
      {item(false, 'Create', <Plus size={26} strokeWidth={1.8} />, onCreate)}
    </nav>
  );
};
