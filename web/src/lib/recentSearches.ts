const storageKey = (userId?: string | null) => `grom_recent_searches_${userId || 'default'}`;

export function loadRecentSearches<T>(userId?: string | null): T[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveRecentSearches(userId: string | null | undefined, items: unknown[]) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(items));
  } catch {
    // ignore
  }
}

export const forgetRecentSearches = (userId: string) => localStorage.removeItem(storageKey(userId));
