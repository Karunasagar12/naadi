/**
 * The "Count aloud" switch. It is ON on every first visit and after every new Start: the choice is no longer remembered
 * between visits (a remembered "off" from an earlier try made the switch show OFF on a new emergency). Switching it off
 * only lasts until the next Start. Every storage touch is wrapped: storage can throw or be empty.
 */
export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem?(k: string): void;
}

export const COUNT_ALOUD_DEFAULT = false;

const KEY = 'naadi.coach2.countAloud';

function defaultStore(): KV | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Forget the "off" an older version of this page saved, so it can never switch the count off again. */
export function clearSavedCountAloud(store: KV | null = defaultStore()): void {
  try {
    store?.removeItem?.(KEY);
  } catch {
    /* nothing saved, or storage is blocked: the default is on anyway */
  }
}
