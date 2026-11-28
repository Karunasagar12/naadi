import { useState } from 'react';
import { LANGS, LANG_META, ui, type Lang } from '@naadi/core';
import { audioEngine } from '../lib/audio';
import { navigate } from '../lib/router';
import { saveLang, savedLang } from '../lib/prefs';

export function Home() {
  const [lang, setLang] = useState<Lang | null>(savedLang);
  const t = (k: Parameters<typeof ui>[1]) => ui(lang ?? 'en', k);

  const go = (mode: 'live' | 'practice') => {
    // Unlock audio inside the tap itself, or the browser keeps the coach silent.
    void audioEngine().unlock();
    const q = new URLSearchParams({ mode, lang: lang ?? 'auto' });
    navigate(`/coach?${q}`);
  };

  const pick = (l: Lang | null) => {
    setLang(l);
    saveLang(l);
  };

  return (
    <div className="home">
      <header>
        <span className="wordmark">
          <i aria-hidden="true" />
          Naadi
        </span>
        <span className="chip">Call 108 for an ambulance</span>
      </header>

      <main>
        {/* The brand is the beat: a heart-rate mark that pulses at the 110 per minute the coach keeps. */}
        <section className="beat-mark" aria-hidden="true">
          <div className="beat-orb">
            <i />
            <b>110</b>
            <small>/ min</small>
          </div>
        </section>

        <div className="actions">
          <button className="start" onClick={() => go('live')}>
            <div>
              <strong>{t('emergency')}</strong>
              <span>{t('emergencySub')}</span>
            </div>
            <span className="go" aria-hidden="true">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </span>
          </button>
          <button className="practice" onClick={() => go('practice')}>
            <div>
              <strong>{t('practice')}</strong>
              <span>{t('practiceSub')}</span>
            </div>
            <span className="chip tag" aria-hidden="true">
              PRACTICE
            </span>
          </button>
        </div>

        <section className="langs" aria-label={t('chooseLanguage')}>
          <h2>{t('chooseLanguage')}</h2>
          <div className="row">
            <button className="chip" aria-pressed={lang === null} onClick={() => pick(null)} title="Naadi listens and picks up your language">
              Auto
            </button>
            {LANGS.map((l) => (
              <button key={l} className="chip" lang={l} aria-pressed={lang === l} onClick={() => pick(l)}>
                {LANG_META[l].native}
              </button>
            ))}
          </div>
        </section>
      </main>

      <footer>
        <span>Hands-only CPR, guided at 110 per minute.</span>
        <a href="/console" onClick={(e) => (e.preventDefault(), navigate('/console'))}>
          108 console
        </a>
      </footer>
    </div>
  );
}
