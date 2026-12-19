import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { isNativeApp } from './api';

// The home-screen (PWA) version needs this to open offline; the Android and desktop apps ship their files.
if ('serviceWorker' in navigator && import.meta.env.PROD && !isNativeApp()) {
  void navigator.serviceWorker.register('/sw.js');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
