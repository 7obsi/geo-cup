import { useEffect, useState } from 'react';

/** QR code rendered in the browser; the library loads only when a QR is shown. */
export function QrCode({ text, label, className = '' }: { text: string; label: string; className?: string }) {
  const [svg, setSvg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    import('qrcode')
      .then((mod) => {
        // CommonJS package: the API sits on `default` once bundled.
        const QR = (mod as unknown as { default?: typeof mod }).default ?? mod;
        return QR.toString(text, {
          type: 'svg',
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#13213A', light: '#FFFFFF' },
        });
      })
      .then((s) => alive && setSvg(s))
      .catch(() => alive && setSvg(null));
    return () => {
      alive = false;
    };
  }, [text]);

  if (!svg) {
    return (
      <div className={`qr qr--placeholder ${className}`} role="img" aria-label={label}>
        QR code…
      </div>
    );
  }
  // The SVG comes from the qrcode library for our own URL, not from user input.
  return <div className={`qr ${className}`} role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />;
}
