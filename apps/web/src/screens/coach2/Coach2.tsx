import { useEffect, useState } from 'react';
import { useLocation, navigate } from '../../lib/router';
import { savedLang } from '../../lib/prefs';
import { serverConfig } from '../../lib/api';
import { fallbackPath, langParam, liveRoute, takeJoinFromAddress, withTimeout, type Route } from '../../lib/coach2-live';
import Coach2Live from './Coach2Live';
import Coach2Preview from './Coach2Preview';

/**
 * /coach2: the agent coach. With a server agent and English or Hindi it is the live coach; with
 * `?preview=1` it is the scripted preview of the screens; in every other case it hands over to today's
 * coach, so nobody is left with nothing.
 */
export default function Coach2() {
  const p = useLocation().searchParams;
  // A link texted by the phone line names the incident the call started, in the fragment: read once, then removed.
  const [taken] = useState(() =>
    takeJoinFromAddress({
      hash: window.location.hash,
      pathname: window.location.pathname,
      search: window.location.search,
      state: window.history.state,
      replace: (state, url) => window.history.replaceState(state, '', url),
    }),
  );
  const lang = langParam(p.get('lang') ?? taken.lang, savedLang());
  const preview = p.get('preview') === '1';
  const join = taken.join;
  const theme = p.get('theme') === 'light' || p.get('theme') === 'dark' ? p.get('theme')! : 'auto';
  const [route, setRoute] = useState<Route | null>(preview ? 'preview' : null);

  useEffect(() => {
    if (preview) return setRoute('preview');
    let alive = true;
    // A slow or dead server must not leave a blank screen: after 4 s, today's coach.
    void withTimeout(serverConfig(), 4000, {} as { agent?: boolean; stt?: boolean; voices?: boolean }).then((cfg) => {
      if (!alive) return;
      const r = liveRoute(cfg, lang, false);
      if (r === 'fallback') navigate(fallbackPath(lang), true);
      else setRoute(r);
    });
    return () => {
      alive = false;
    };
  }, [preview, lang]);

  if (route === 'preview') return <Coach2Preview />;
  if (route === 'live') return <Coach2Live lang={lang} theme={theme} join={join} />;
  return <div className="c2" data-theme={theme} />;
}
