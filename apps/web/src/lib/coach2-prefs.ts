/** The "Count aloud" switch, remembered in this browser. Every storage touch is wrapped: it can throw or be empty. */
export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

const KEY = 'naadi.coach2.countAloud';

function defaultStore(): KV | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** On unless the person turned it off. */
export function readCountAloud(store: KV | null = defaultStore()): boolean {
  try {
    return store?.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function writeCountAloud(on: boolean, store: KV | null = defaultStore()): void {
  try {
    store?.setItem(KEY, on ? 'on' : 'off');
  } catch {
    /* not remembered: the switch still works for this visit */
  }
}
