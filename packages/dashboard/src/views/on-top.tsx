// ON TOP (design phone-p1 D9): the view above every other program's windows, where the browser can (Document
// Picture-in-Picture: Chrome and Edge). The view is drawn into an element of its own, and that element moves to the
// small window and back: nothing is drawn anew, so the stream, a recording and the trace go on.

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button, useMode } from '../ui/index.ts';

interface PictureInPicture {
  requestWindow(o: { width: number; height: number }): Promise<Window>;
}
const pictureInPicture = (): PictureInPicture | undefined => (globalThis as { documentPictureInPicture?: PictureInPicture }).documentPictureInPicture;

/** The new window looks as this one: its stylesheets, its tokens, its mode. */
function dress(w: Window): void {
  for (const el of document.querySelectorAll('link[rel="stylesheet"], style')) {
    w.document.head.append(w.document.importNode(el, true));
  }
  w.document.documentElement.style.cssText = document.documentElement.style.cssText;
  w.document.title = document.title;
  w.document.body.className = 'view-page';
}

export function OnTop({ children }: { children: (button: ReactNode) => ReactNode }) {
  const { mode } = useMode();
  const [host] = useState(() => Object.assign(document.createElement('div'), { className: 'view-host' }));
  const slot = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState<Window | null>(null);
  useLayoutEffect(() => {
    slot.current!.append(host);
  }, [host]);
  useEffect(() => {
    if (top) {
      top.document.documentElement.dataset.mode = mode;
    }
  }, [top, mode]);
  useEffect(() => () => top?.close(), [top]);
  const api = pictureInPicture();
  const press = async () => {
    if (top) {
      top.close();
      return;
    }
    const w = await api!.requestWindow({ width: innerWidth, height: innerHeight }).catch(() => null);
    if (!w) {
      return;
    }
    dress(w);
    w.document.body.append(host);
    w.addEventListener('pagehide', () => {
      slot.current?.append(host);
      setTop(null);
    });
    setTop(w);
  };
  const button = api ? (
    <Button variant="quiet" data-action="on-top" aria-pressed={top !== null} onClick={() => void press()}>
      {top ? 'Back' : 'On top'}
    </Button>
  ) : null;
  return (
    <>
      <div ref={slot} className="view-slot" data-away={top ? '' : undefined} />
      {top ? <p className="view-elsewhere">It is on top of your other windows. Closing this window closes it too.</p> : null}
      {createPortal(children(button), host)}
    </>
  );
}
