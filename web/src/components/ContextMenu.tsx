import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';

export type MenuItem = { label: string; icon: LucideIcon; onSelect: () => void } | 'divider';
export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

/** Right-click menu at the cursor. Closes on click outside, Escape, scroll or window blur. */
export const ContextMenu: React.FC<{ menu: MenuState; onClose: () => void }> = ({ menu, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  // Keep it on screen near the edges.
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({
      left: Math.min(menu.x, window.innerWidth - r.width - 8),
      top: menu.y + r.height > window.innerHeight - 8 ? Math.max(8, menu.y - r.height) : menu.y,
    });
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [menu]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[100] min-w-[220px] py-1 rounded-md bg-[#282828] shadow-[0_16px_40px_rgba(0,0,0,0.6)] select-none"
    >
      {menu.items.map((item, i) =>
        item === 'divider' ? (
          <div key={i} className="my-1 h-px bg-white/10" />
        ) : (
          <button
            key={item.label}
            role="menuitem"
            onClick={() => {
              onClose();
              item.onSelect();
            }}
            className="w-full flex items-center gap-3 px-3 py-2 text-[13px] text-white/90 hover:bg-white/10 focus:bg-white/10 outline-none text-left"
          >
            <item.icon size={16} className="shrink-0 text-white/80" />
            {item.label}
          </button>
        )
      )}
    </div>,
    document.body
  );
};
