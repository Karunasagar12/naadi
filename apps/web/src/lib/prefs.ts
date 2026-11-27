import { isLang, LANGS, type Lang } from '@naadi/core';

const KEY = 'naadi:lang';

export function savedLang(): Lang | null {
  try {
    const v = localStorage.getItem(KEY);
    if (isLang(v)) return v;
    if (v === 'auto') return null;
  } catch {
    /* storage blocked */
  }
  // First visit: follow the phone's language if we speak it, else listen and detect.
  for (const l of navigator.languages ?? [navigator.language]) {
    const base = l.toLowerCase().split('-')[0];
    if (base && base !== 'en' && (LANGS as readonly string[]).includes(base)) return base as Lang;
  }
  return null;
}

export function saveLang(l: Lang | null) {
  try {
    localStorage.setItem(KEY, l ?? 'auto');
  } catch {
    /* storage blocked */
  }
}
