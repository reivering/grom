import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Server } from 'lucide-react';
import qrcode from 'qrcode-generator';
import type { SyncAction } from '../api';
import { useLibrary } from '../context/LibraryContext';
import { forgetScannedCode, onScannedCode, scannedCode } from '../lib/syncLink';

const BUTTON =
  'h-9 px-4 rounded-full bg-white/10 hover:bg-white/15 disabled:opacity-50 text-white text-[13px] font-medium transition-colors inline-flex items-center gap-2';

/** Settings for the library inside the app: the same on all your devices, with a code. */
export const SyncCard: React.FC<{ onUseServer: () => void }> = ({ onUseServer }) => {
  const { sync, syncNow } = useLibrary();
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  useEffect(
    () =>
      onScannedCode(() => {
        setTyped(scannedCode());
        forgetScannedCode();
      }),
    []
  );
  const scanned = typed !== '' && typed !== sync?.code;

  const link = sync?.link;
  const qr = useMemo(() => {
    if (!link) return null;
    const code = qrcode(0, 'M');
    code.addData(link);
    code.make();
    return code.createDataURL(6, 24);
  }, [link]);

  const run = async (action: SyncAction) => {
    setBusy(true);
    const result = await syncNow(action);
    setBusy(false);
    if (action.action === 'join' && result && !result.error) setTyped('');
  };

  return (
    <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5">
      <div className="flex items-center gap-2.5 mb-2">
        <RefreshCw size={18} className={`text-[#a7a7a7] ${busy ? 'animate-spin' : ''}`} />
        <h2 className="text-[16px] font-semibold text-white">Sync your devices</h2>
      </div>

      {sync?.code ? (
        <>
          <p className="text-[13px] text-[#a7a7a7] mb-3">
            Point your phone's camera at the QR code, or type the code in Settings on your other device. Anyone who has it can see and change your
            playlists and likes. Downloads and recently played songs stay on each device.
          </p>
          {qr && <img src={qr} alt="QR code with your sync code" className="w-44 h-44 rounded-lg mb-3 [image-rendering:pixelated]" />}
          <p className="text-[18px] font-semibold text-white tracking-wider select-all mb-3">{sync.code}</p>
        </>
      ) : (
        <p className="text-[13px] text-[#a7a7a7] mb-4">
          {sync?.available === false
            ? 'Your library is saved on this device only.'
            : 'Your library is saved on this device only. Get a code here and type it on your other device to have the same playlists and likes on both. It is free, and encrypted before it leaves this device.'}
        </p>
      )}

      <p role="status" className={`text-[13px] mb-4 empty:hidden ${sync?.error ? 'text-red-400' : 'text-white'}`}>
        {sync?.error ?? (sync?.code ? 'Everything is synced' : '')}
      </p>

      {sync?.available && (!sync.code || scanned) && (
        <form
          className="flex flex-wrap gap-2 mb-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run({ action: 'join', code: typed });
          }}
        >
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-label="Code from your other device"
            placeholder="Code from your other device"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            className="h-9 w-[270px] max-w-full px-4 rounded-full bg-black border border-white/25 focus:border-white/60 outline-none text-[13px] text-white placeholder:text-[#8e8e8e]"
          />
          <button type="submit" disabled={busy || !typed.trim()} className={BUTTON}>
            Use this code
          </button>
        </form>
      )}

      <div className="flex flex-wrap gap-2">
        {sync?.available && !sync.code && (
          <button disabled={busy} onClick={() => void run({ action: 'start' })} className={BUTTON}>
            Get a code
          </button>
        )}
        {sync?.code && (
          <>
            <button disabled={busy} onClick={() => void run({ action: 'sync' })} className={BUTTON}>
              Sync now
            </button>
            <button disabled={busy} onClick={() => void run({ action: 'stop' })} className={BUTTON}>
              Stop syncing here
            </button>
          </>
        )}
        <button onClick={onUseServer} className={BUTTON}>
          <Server size={14} />
          Use your own server
        </button>
      </div>
    </section>
  );
};
