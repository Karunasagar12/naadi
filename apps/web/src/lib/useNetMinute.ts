import { useEffect, useState } from 'react';
import { serverConfig } from './api';

/** Length of one simulated network minute in ms, or undefined until the server has said. */
export function useNetMinuteMs(): number | undefined {
  const [ms, setMs] = useState<number | undefined>();
  useEffect(() => {
    let live = true;
    void serverConfig().then((c) => live && setMs(c.netMinuteMs));
    return () => {
      live = false;
    };
  }, []);
  return ms;
}
