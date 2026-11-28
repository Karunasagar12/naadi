import { useState } from 'react';
import { LANGS, LANG_META, ui, type Lang } from '@naadi/core';
import { audioEngine } from '../lib/audio';
import { navigate } from '../lib/router';
import { saveLang, savedLang } from '../lib/prefs';
import { PulseLine } from '../components/PulseLine';

export function Home() {
  const [lang, setLang] = useState<Lang | null>(savedLang);
  const t = (k: Parameters<typeof ui>[1]) => ui(lang ?? 'en', k);
  const shown = lang ?? 'en';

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
          naadi
        </span>
        <a className="chip call" href="tel:108">
          <PhoneIcon />
          Call 108
        </a>
      </header>

      <main>
        {/* The brand is the beat: a live trace at the 110 per minute the coach keeps. */}
        <section className="hero">
          <div className="trace">
            <PulseLine />
          </div>
          <h1>
            naadi<span>.</span>
          </h1>
          <p>
            <b>A voice that talks you through CPR</b> in your language, until the ambulance comes.
          </p>
        </section>

        <div className="actions">
          <button className="start" onClick={() => go('live')}>
            <PulseLine className="bg-trace" color="#1a0802" speed={110} />
            <div lang={shown}>
              <strong lang={shown}>{t('emergency')}</strong>
              <span>{t('emergencySub')}</span>
            </div>
            <span className="go" aria-hidden="true">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </span>
          </button>
          <button className="practice" onClick={() => go('practice')}>
            <span className="pi" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="8" width="18" height="9" rx="4.5" />
                <path d="M7 8V6.5M17 8V6.5" />
              </svg>
            </span>
            <div lang={shown}>
              <strong>{t('practice')}</strong>
              <span>{t('practiceSub')}</span>
            </div>
            <svg className="arrow" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </div>

        <section className="langs" aria-label={t('chooseLanguage')}>
          <span className="eyebrow" lang={shown}>
            {t('chooseLanguage')}
          </span>
          <div className="row">
            <button className="lang-tile" aria-pressed={lang === null} onClick={() => pick(null)} title="Naadi listens and picks up your language">
              <b>Auto</b>
              <small>Listens first</small>
            </button>
            {LANGS.map((l) => (
              <button key={l} className="lang-tile" aria-pressed={lang === l} onClick={() => pick(l)}>
                <b lang={l}>{LANG_META[l].native}</b>
                <small>{LANG_META[l].name}</small>
              </button>
            ))}
          </div>
        </section>
      </main>

      <footer>
        <span>Hands-only CPR · 8 languages</span>
        <a href="/console" onClick={(e) => (e.preventDefault(), navigate('/console'))}>
          108 console
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 17L17 7M9 7h8v8" />
          </svg>
        </a>
      </footer>
    </div>
  );
}

function PhoneIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8z" />
    </svg>
  );
}
