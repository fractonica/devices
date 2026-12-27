/* HERON's face, drawn on a canvas in the phone's own shape. The colours are the token table's (web/app/design/tokens.js).
   One eye: the clock's arc ring, thirteen whole waves. One mouth: a wave that opens when it speaks.
   s: { x, y  where it looks, -1..1; lid 0 open .. 1 shut; joy -1..1; talk 0..1; t seconds; sleep 0..1; wide 0..1 } */
const HERON_C = { void: '#040506', plate: '#0b0e12', etch1: '#12161b', etch2: '#262d36', etch3: '#48525e', bone: '#e9ecf0', lumen: '#8df3e9', mid: '#4bb3ab', dim: '#245a57' };

function heronFace(g, W, H, s) {
  const C = HERON_C, cx = W / 2, cy = H * 0.40, R = W * 0.405, T = Math.PI * 2;
  const arc = (x, y, r, a, b) => { g.beginPath(); g.arc(x, y, r, a, b); g.stroke(); };
  const bg = g.createRadialGradient(cx, cy, 0, cx, cy, H * 0.6);
  bg.addColorStop(0, C.plate); bg.addColorStop(1, C.void); g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.lineCap = 'round';
  // machining marks
  g.strokeStyle = C.etch1; g.lineWidth = W * 0.003;
  for (let r = R * 1.12; r < H * 0.62; r += W * 0.055) arc(cx, cy, r, 0, T);

  // the arc ring: 26 half cycles, lit from the top as far as the eye is awake
  const ring = (rad, n, w, lit, spin, on, off) => {
    const d = T / n, rr = rad * Math.tan(d / 2), c = rad / Math.cos(d / 2);
    g.lineWidth = w;
    for (let k = 0; k < n; k++) {
      const m = -Math.PI / 2 + (k + 0.5) * d + spin, out = k % 2 === 0, half = Math.PI / 2 + (out ? d / 2 : -d / 2), a = out ? m : m + Math.PI;
      g.strokeStyle = k < lit * n ? on : off;
      arc(cx + c * Math.cos(m), cy + c * Math.sin(m), rr, a - half, a + half);
    }
  };
  const awake = 1 - s.sleep;
  g.shadowColor = C.lumen; g.shadowBlur = W * 0.02 * awake;
  ring(R * 0.93, 26, W * 0.0105, awake, 0, C.lumen, C.etch3);
  g.shadowBlur = 0;

  // the iris follows the gaze, the pupil goes a little farther
  const open = Math.max(0, 1 - s.lid), ix = cx + s.x * R * 0.16, iy = cy + s.y * R * 0.16, ri = R * (0.64 + 0.04 * s.wide);
  g.save();
  // lids: an upper one that falls, a lower one that rises when it is glad
  const up = cy - R * 0.80 + (1 - open) * R * 0.80, glad = Math.max(0, s.joy), low = cy + R * 0.86 - glad * R * 0.10 - (1 - open) * R * 0.80;
  g.beginPath(); g.moveTo(cx - R * 0.84, up + (1 - open) * R * 0.05);
  g.quadraticCurveTo(cx, up - R * 0.16 * open + (1 - open) * R * 0.12, cx + R * 0.84, up + (1 - open) * R * 0.05);
  g.lineTo(cx + R * 0.84, low); g.quadraticCurveTo(cx, low - R * 0.86 * glad, cx - R * 0.84, low); g.closePath();
  if (open > 0.04) {
    g.clip();
    const ir = g.createRadialGradient(ix, iy, ri * 0.2, ix, iy, ri);
    ir.addColorStop(0, C.dim); ir.addColorStop(0.62, C.mid); ir.addColorStop(0.94, C.lumen); ir.addColorStop(1, C.mid);
    g.fillStyle = ir; g.beginPath(); g.arc(ix, iy, ri, 0, T); g.fill();
    g.strokeStyle = 'rgba(4,5,6,.34)'; g.lineWidth = W * 0.004;
    for (let k = 0; k < 65; k++) { const a = T * k / 65, r0 = ri * (k % 5 ? 0.70 : 0.60); g.beginPath(); g.moveTo(ix + r0 * Math.cos(a), iy + r0 * Math.sin(a)); g.lineTo(ix + ri * 0.93 * Math.cos(a), iy + ri * 0.93 * Math.sin(a)); g.stroke(); }
    const px = ix + s.x * R * 0.09, py = iy + s.y * R * 0.09, rp = ri * (0.50 + 0.10 * s.wide);
    g.fillStyle = C.void; g.beginPath(); g.arc(px, py, rp, 0, T); g.fill();
    // the light in it is a crescent, as the Moon's
    g.fillStyle = C.bone; g.beginPath(); g.arc(px - rp * 0.30, py - rp * 0.32, rp * 0.36, 0, T); g.fill();
    g.fillStyle = C.void; g.beginPath(); g.arc(px - rp * 0.16, py - rp * 0.22, rp * 0.31, 0, T); g.fill();
    g.fillStyle = C.bone; g.beginPath(); g.arc(px + rp * 0.36, py + rp * 0.34, rp * 0.10, 0, T); g.fill();
  }
  g.restore();
  if (open < 0.12) { g.strokeStyle = C.lumen; g.lineWidth = W * 0.016; g.beginPath(); g.moveTo(cx - R * 0.56, cy - R * 0.02); g.quadraticCurveTo(cx, cy + R * 0.30, cx + R * 0.56, cy - R * 0.02); g.stroke(); }

  // the mouth: five half cycles; gladness bends their line, speech lifts them
  const my = H * 0.735, mw = W * (0.17 + 0.09 * s.talk), n = 5, amp = W * (0.004 + 0.085 * s.talk) * awake, bend = W * 0.12 * s.joy * (1 - 0.7 * s.talk);
  g.strokeStyle = C.lumen; g.lineWidth = W * 0.021; g.shadowColor = C.lumen; g.shadowBlur = W * 0.018 * awake; g.beginPath();
  for (let i = 0; i <= 80; i++) {
    const u = i / 80 * 2 - 1, env = 1 - u * u, y = my + bend * (1 - u * u) - bend * 0.5 + amp * env * Math.sin((u + 1) / 2 * n * Math.PI + s.t * 9 * (s.talk > 0.02 ? 1 : 0));
    i ? g.lineTo(cx + u * mw, y) : g.moveTo(cx + u * mw, y);
  }
  g.stroke(); g.shadowBlur = 0;
}
