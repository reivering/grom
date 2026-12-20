import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { isNativeApp } from './api';

// The home-screen (PWA) version needs this to open offline; the Android and desktop apps ship their files.
// In the desktop and Android apps the webview's own right-click menu (Back, Forward, Reload) is
// meaningless; keep it only where it's useful: text boxes and selected text.
if (isNativeApp()) {
  document.addEventListener('contextmenu', (e) => {
    const el = e.target as HTMLElement;
    const editable = el.closest('input, textarea, [contenteditable="true"]');
    if (!editable && !window.getSelection()?.toString()) e.preventDefault();
  });
}

if ('serviceWorker' in navigator && import.meta.env.PROD && !isNativeApp()) {
  void navigator.serviceWorker.register('/sw.js');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
