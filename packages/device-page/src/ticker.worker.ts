// Timers that go on in a page nobody looks at: a browser slows down the page's own to once a second and then to once a
// minute, but not a worker's, and a device that says nothing for a minute is a device that is gone.
const timers = new Map<number, ReturnType<typeof setTimeout>>();
addEventListener('message', (e: MessageEvent<{ id: number; ms: number | null }>) => {
  const { id, ms } = e.data;
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (ms !== null) {
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        (postMessage as (m: number) => void)(id);
      }, ms),
    );
  }
});
