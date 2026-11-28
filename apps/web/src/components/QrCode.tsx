import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

/** Drawn on the phone itself, so the crew can scan it even when the network has dropped. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } })
      .then((s) => alive && setSvg(s))
      .catch(() => alive && setSvg(null));
    return () => {
      alive = false;
    };
  }, [text]);
  if (!svg) return null;
  return <div className="qr-img" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />;
}
