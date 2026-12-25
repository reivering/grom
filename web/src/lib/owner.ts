/**
 * Whose data is kept on this device: one account on one server, or the library inside the app.
 * Downloads, offline copies and notes all carry it, so the next person to sign in here never gets
 * somebody else's.
 */
let owner: string | null = null;
const listeners = new Set<() => void>();

export const getOwner = () => owner;

export function setOwner(next: string | null) {
  if (next === owner) return;
  owner = next;
  listeners.forEach((l) => l());
}

export function onOwnerChange(then: () => void): () => void {
  listeners.add(then);
  return () => listeners.delete(then);
}
