// A widget that is a page of one's own (`html`). It runs as nobody (a sandboxed frame with no origin), so it cannot reach
// the page around it, the hub or a token. What it has is the object `fractonica`, put before its own code:
//   fractonica.answer(value)   its answer: the widget is over
//   fractonica.say(value)      something on the way (widget_wait gives it to who asked)
//   fractonica.close()         taken off without an answer
// Each becomes a message to the page around it, which hands it on.
// It stands on a dark page: until its own style says otherwise it is dark with light words, so one that sets only some of
// its colours can still be read.

const BRIDGE = `<style>:root{color-scheme:dark;background:#040506;font:300 18px/1.5 system-ui,sans-serif}</style><script>(function () {
  function tell(does, value) { parent.postMessage({ fractonica: does, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) }, '*'); }
  window.fractonica = Object.freeze({ answer: function (v) { tell('answer', v); }, say: function (v) { tell('say', v); }, close: function () { tell('close'); } });
})();</script>`;

/** The page with that object, where it changes nothing else: at the start of its head, else after its doctype. */
export function withBridge(html: string): string {
  const at = /<head(?:\s[^>]*)?>/i.exec(html) ?? /<html(?:\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  const cut = at ? at.index + at[0].length : 0;
  return `${html.slice(0, cut)}${BRIDGE}${html.slice(cut)}`;
}
