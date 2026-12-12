'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Renders someone else's HTML mail safely: a sandboxed iframe with no scripts, a CSP that allows no network
 * (remote images only after the user asks), and links that open in a new tab.
 */
export function EmailFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [images, setImages] = useState(false);
  const hasRemote = /(?:src|background)\s*=\s*["']?https?:/i.test(html) || /url\(\s*["']?https?:/i.test(html);
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data: cid:${images ? ' https:' : ''}; font-src data:`;
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{margin:0;font:14px/1.5 system-ui,sans-serif;color:#1c1c1e;word-break:break-word}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${html}</body></html>`;

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const fit = (): void => {
      const root = frame.contentDocument?.documentElement;
      if (!root) return;
      frame.style.height = '0px'; // shrink first so the page's real height is measured, not the old frame's
      frame.style.height = `${Math.min(root.scrollHeight + 4, 6000)}px`;
    };
    let observer: ResizeObserver | undefined;
    const onLoad = (): void => {
      fit();
      const body = frame.contentDocument?.body;
      if (body && typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(fit);
        observer.observe(body);
      }
    };
    frame.addEventListener('load', onLoad);
    if (frame.contentDocument?.readyState === 'complete') onLoad();
    return () => {
      frame.removeEventListener('load', onLoad);
      observer?.disconnect();
    };
  }, [doc]);

  return (
    <div>
      {hasRemote && !images && (
        <div className="banner" role="status">
          <span>Remote images are blocked to protect your privacy.</span>
          <button className="btn small" onClick={() => setImages(true)}>Load images</button>
        </div>
      )}
      <iframe
        ref={ref}
        scrolling="no"
        className="msg-frame"
        title="Email content"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={doc}
      />
    </div>
  );
}
