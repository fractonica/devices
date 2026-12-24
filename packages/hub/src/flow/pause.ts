/** Resolves after `ms`; rejects with the signal's reason once it aborts. Leaves no listener behind: a flow waits often. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) {
      stop();
    } else {
      signal.addEventListener('abort', stop, { once: true });
    }
  });
}

/** `p`, unless the signal aborts first: then `onAbort` is called and its reason thrown. */
export async function unless<T>(p: Promise<T>, signal: AbortSignal, onAbort: () => void = () => undefined): Promise<T> {
  let stop = () => {};
  const aborted = new Promise<never>((_ok, reject) => {
    stop = () => {
      onAbort();
      reject(signal.reason as Error);
    };
  });
  if (signal.aborted) {
    stop();
  } else {
    signal.addEventListener('abort', stop, { once: true });
  }
  p.catch(() => undefined);
  try {
    return await Promise.race([p, aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
