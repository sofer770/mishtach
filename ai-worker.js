/* עלה סטודיו - עובד AI לשכבות קסם. רץ בתהליך נפרד כדי שהממשק והמחשב לא ייתקעו, ונסגר בסוף העבודה כדי לשחרר זיכרון.
   מודלים: איתור טקסט PP-OCRv4 (Apache 2.0), SlimSAM (Apache 2.0), LaMa (Apache 2.0). הכול רץ במחשב. */
const VENDOR = new URL('vendor/', self.location.href).href;
let LAMA_URL = 'https://huggingface.co/HiggityPiggity/lama-onnx-fp16/resolve/main/lama_fp16w.onnx';
let ort = null;
const prog = (t) => self.postMessage({ type: 'prog', t });
const cnv = (w, h) => new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
const ctx2 = (c) => c.getContext('2d', { willReadFrequently: true });
const cdist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hex2rgb = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const rgb2hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
const HASFILTER = (() => { try { const x = cnv(2, 2).getContext('2d'); x.filter = 'blur(1px)'; return x.filter === 'blur(1px)'; } catch (e) { return false; } })();
function blurC(c, r) {
  const o = cnv(c.width, c.height), x = o.getContext('2d');
  if (r <= 0) { x.drawImage(c, 0, 0); return o; }
  if (HASFILTER) { x.drawImage(c, 0, 0); x.filter = `blur(${r}px)`; x.drawImage(c, 0, 0); x.drawImage(c, 0, 0); return o; }
  const k = Math.max(1, r), s = cnv(c.width / k, c.height / k), sx = s.getContext('2d'); sx.imageSmoothingQuality = 'high'; sx.drawImage(c, 0, 0, s.width, s.height);
  x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0); x.drawImage(s, 0, 0, c.width, c.height); return o;
}
function maskBox(m, th = 40) { const W = m.width, H = m.height, d = ctx2(m).getImageData(0, 0, W, H).data; let x0 = W, y0 = H, x1 = -1, y1 = -1, n = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > th) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return n ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, n } : null; }

/* ---------- טעינת מודלים (נשמרים בדפדפן אחרי ההורדה הראשונה) ---------- */
async function ortLib() {
  if (ort) return ort;
  ort = await import(VENDOR + 'ort.webgpu.min.mjs');
  ort.env.wasm.wasmPaths = VENDOR; ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2))) : 1; ort.env.wasm.proxy = false;
  return ort;
}
async function fetchModel(url, label) {
  const cache = await caches.open('mishtach-models').catch(() => null);
  let r = (cache && (await cache.match(url))) || (await caches.match(url).catch(() => null));
  if (!r) {
    const res = await fetch(url); if (!res.ok) throw new Error('הורדת המודל נכשלה (' + res.status + ')');
    const total = +res.headers.get('content-length') || 0, rd = res.body.getReader(), parts = []; let got = 0, last = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; if (got - last > 2e6) { last = got; prog(label + ' (פעם אחת בלבד): ' + Math.round(got / 1048576) + (total ? ' מתוך ' + Math.round(total / 1048576) : '') + ' MB'); } }
    const blob = new Blob(parts); if (cache) await cache.put(url, new Response(blob)).catch(() => {});
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Uint8Array(await r.arrayBuffer());
}
const SES = {};
async function drop(...keys) { for (const k of keys) if (SES[k]) { try { await SES[k].release(); } catch (e) { /* */ } delete SES[k]; } }
async function session(key, url, label) {
  if (SES[key]) return SES[key];
  const o = await ortLib(), buf = url.startsWith(VENDOR) ? new Uint8Array(await (await fetch(url)).arrayBuffer()) : await fetchModel(url, label);
  SES[key] = await o.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  return SES[key];
}

/* ---------- איתור טקסט (מיקום בלבד, התוכן לא משתנה) ---------- */
async function detectText(base) {
  prog('בודק אם יש טקסט בתמונה…');
  const ses = await session('det', VENDOR + 'ocr/text-det.onnx'), o = await ortLib();
  const W = base.width, H = base.height, k = Math.min(1, 1280 / Math.max(W, H)), dw = Math.max(32, Math.round(W * k / 32) * 32), dh = Math.max(32, Math.round(H * k / 32) * 32);
  const c = cnv(dw, dh), x = ctx2(c); x.imageSmoothingQuality = 'high'; x.drawImage(base, 0, 0, dw, dh);
  const d = x.getImageData(0, 0, dw, dh).data, n = dw * dh, f = new Float32Array(3 * n), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let i = 0; i < n; i++) for (let ch = 0; ch < 3; ch++) f[ch * n + i] = (d[i * 4 + 2 - ch] / 255 - mean[ch]) / std[ch];
  const out = await ses.run({ [ses.inputNames[0]]: new o.Tensor('float32', f, [1, 3, dh, dw]) }), P = out[ses.outputNames[0]].data;
  const lab = new Int32Array(n).fill(-1), boxes = [], st = [];
  for (let i = 0; i < n; i++) {
    if (lab[i] >= 0 || P[i] <= 0.3) continue;
    let x0 = dw, y0 = dh, x1 = 0, y1 = 0, cnt = 0, sum = 0; st.length = 0; st.push(i); lab[i] = boxes.length;
    while (st.length) { const j = st.pop(), jx = j % dw, jy = (j - jx) / dw; cnt++; sum += P[j]; if (jx < x0) x0 = jx; if (jx > x1) x1 = jx; if (jy < y0) y0 = jy; if (jy > y1) y1 = jy;
      for (const q of [j - 1, j + 1, j - dw, j + dw]) { if (q < 0 || q >= n || lab[q] >= 0 || P[q] <= 0.3) continue; const qx = q % dw; if (Math.abs(qx - jx) > 1) continue; lab[q] = boxes.length; st.push(q); } }
    boxes.push({ x0, y0, x1, y1, cnt, sc: sum / cnt });
  }
  const sx = W / dw, sy = H / dh;
  return boxes.filter((b) => b.sc >= 0.68 && b.cnt >= 12 && b.y1 - b.y0 >= 2 && (b.x1 - b.x0 + 1) >= (b.y1 - b.y0 + 1) * 1.3 && b.cnt >= (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * 0.45).map((b) => {
    const w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1, u = (w * h * 1.6) / (2 * (w + h));
    const X0 = Math.max(0, (b.x0 - u) * sx), Y0 = Math.max(0, (b.y0 - u) * sy), X1 = Math.min(W, (b.x1 + 1 + u) * sx), Y1 = Math.min(H, (b.y1 + 1 + u) * sy);
    return { x: X0, y: Y0, w: X1 - X0, h: Y1 - Y0 };
  }).filter((l) => l.h >= 6 && l.w >= 6).reduce((acc, b) => { acc.push(b); let ch = true; while (ch) { ch = false;
    for (let i = 0; i < acc.length && !ch; i++) for (let j = i + 1; j < acc.length && !ch; j++) { const a = acc[i], c2 = acc[j], vo = Math.min(a.y + a.h, c2.y + c2.h) - Math.max(a.y, c2.y), gap = Math.max(a.x, c2.x) - Math.min(a.x + a.w, c2.x + c2.w);
      if (vo > Math.min(a.h, c2.h) * 0.6 && Math.max(a.h, c2.h) / Math.min(a.h, c2.h) < 1.4 && gap < Math.min(a.h, c2.h) * 0.8) { const x = Math.min(a.x, c2.x), y = Math.min(a.y, c2.y); acc[i] = { x, y, w: Math.max(a.x + a.w, c2.x + c2.w) - x, h: Math.max(a.y + a.h, c2.y + c2.h) - y }; acc.splice(j, 1); ch = true; } } }
    return acc; }, []);
}
/* הפרדת האותיות מהרקע בתוך אזור הטקסט */
function textStyle(base, l, pyf, pxf) {
  const W = base.width, H = base.height, pad = Math.max(2, Math.round(l.h * pyf)), px = Math.max(2, Math.round(l.h * pxf)), x0 = Math.max(0, Math.floor(l.x - px)), y0 = Math.max(0, Math.floor(l.y - pad)), x1 = Math.min(W, Math.ceil(l.x + l.w + px)), y1 = Math.min(H, Math.ceil(l.y + l.h + pad)), bw = x1 - x0, bh = y1 - y0;
  const d = ctx2(base).getImageData(x0, y0, bw, bh).data, n = bw * bh, lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  const ord = Array.from(lum).sort((a, b) => a - b), K = 4, cen = [0.04, 0.35, 0.65, 0.96].map((q) => { const v = ord[Math.floor(q * (n - 1))]; let j = 0, bd = 1e9; for (let i = 0; i < n; i += 5) { const dd = Math.abs(lum[i] - v); if (dd < bd) { bd = dd; j = i; } } return [d[j * 4], d[j * 4 + 1], d[j * 4 + 2]]; }), as = new Uint8Array(n);
  for (let it = 0; it < 10; it++) {
    const sum = cen.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) { const p = [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]; let bk = 0, bd = 1e9; for (let k = 0; k < K; k++) { const dd = cdist(p, cen[k]); if (dd < bd) { bd = dd; bk = k; } } as[i] = bk; sum[bk][0] += p[0]; sum[bk][1] += p[1]; sum[bk][2] += p[2]; sum[bk][3]++; }
    sum.forEach((s, k) => { if (s[3]) cen[k] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
  }
  const ring = new Float32Array(K), core = new Float32Array(K); let rn = 0, cn = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const i = y * bw + x, gx = x + x0, gy = y + y0; if (gx >= l.x && gx <= l.x + l.w && gy >= l.y && gy <= l.y + l.h) { core[as[i]]++; cn++; } else { ring[as[i]]++; rn++; } }
  let tk = 0, bs = 1e9; for (let k = 0; k < K; k++) { const c = core[k] / Math.max(1, cn); if (c < 0.03) continue; const sc = (ring[k] / Math.max(1, rn) + 0.01) / c; if (sc < bs) { bs = sc; tk = k; } }
  const lab = new Int32Array(n).fill(-1), keepC = [], st = [];
  for (let i = 0; i < n; i++) {
    if (as[i] !== tk || lab[i] >= 0) continue;
    const id = keepC.length; let cnt = 0, edge = false, inBox = 0, cx0 = 1e9, cx1 = -1, cy0 = 1e9, cy1 = -1; st.push(i); lab[i] = id;
    while (st.length) { const j = st.pop(), jx = j % bw, jy = (j - jx) / bw; cnt++; const gx = jx + x0, gy = jy + y0; if ((jx === 0 && gx > 0) || (jy === 0 && gy > 0) || (jx === bw - 1 && gx < W - 1) || (jy === bh - 1 && gy < H - 1)) edge = true; if (gx >= l.x && gx <= l.x + l.w && gy >= l.y && gy <= l.y + l.h) inBox++; if (jx < cx0) cx0 = jx; if (jx > cx1) cx1 = jx; if (jy < cy0) cy0 = jy; if (jy > cy1) cy1 = jy;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const qx = jx + dx, qy = jy + dy; if (qx < 0 || qy < 0 || qx >= bw || qy >= bh) continue; const q = qy * bw + qx; if (as[q] === tk && lab[q] < 0) { lab[q] = id; st.push(q); } } }
    const cw = cx1 - cx0 + 1, chh = cy1 - cy0 + 1, streak = cw > l.h * 1.2 && chh < l.h * 0.3 && cnt < cw * chh * 0.6;
    keepC.push(cnt < 3 || !inBox || streak ? 0 : !edge || (inBox > cnt * 0.85 && chh < l.h * 1.6) ? 1 : inBox > cnt * 0.3 ? 2 : 0);
  }
  const hard = new Uint8Array(n); let on = 0;
  const mg = l.h * 0.1;
  for (let i = 0; i < n; i++) { if (lab[i] < 0) continue; const kc = keepC[lab[i]]; if (!kc) continue; if (kc === 2) { const gx = (i % bw) + x0, gy = Math.floor(i / bw) + y0; if (gx < l.x - mg || gx > l.x + l.w + mg || gy < l.y - mg || gy > l.y + l.h + mg) continue; } hard[i] = 1; on++; }
  { const out = new Uint8Array(n), q = []; for (let x = 0; x < bw; x++) { q.push(x, (bh - 1) * bw + x); } for (let y = 0; y < bh; y++) { q.push(y * bw, y * bw + bw - 1); }
    while (q.length) { const j = q.pop(); if (out[j] || hard[j]) continue; out[j] = 1; const jx = j % bw; if (jx > 0) q.push(j - 1); if (jx < bw - 1) q.push(j + 1); if (j >= bw) q.push(j - bw); if (j < n - bw) q.push(j + bw); }
    let enc = 0; for (let i = 0; i < n; i++) if (!out[i] && !hard[i]) enc++;
    if (on && enc > on * 0.6) { for (let i = 0; i < n; i++) if (!out[i] && !hard[i]) { hard[i] = 1; on++; } } }
  const tc = cen[tk], m = cnv(bw, bh), mx = ctx2(m), md = mx.createImageData(bw, bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const i = y * bw + x; let a = 0;
    if (hard[i]) a = 255;
    else { let near = false; for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) { const qx = x + dx, qy = y + dy; if (qx >= 0 && qy >= 0 && qx < bw && qy < bh && hard[qy * bw + qx]) { near = true; break; } }
      if (near) { const p = [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]], dt = cdist(p, tc); let dn = 1e9; for (let k = 0; k < K; k++) if (k !== tk) dn = Math.min(dn, cdist(p, cen[k])); a = Math.max(0, Math.min(255, (dn / (dn + dt + 1e-3) - 0.25) * 2 * 255)); } }
    md.data[i * 4 + 3] = a;
  }
  mx.putImageData(md, 0, 0);
  const dens = on / Math.max(1, l.w * l.h), bb = maskBox(m, 128);
  return { color: rgb2hex(...tc), x0, y0, mask: m, weight: dens > 0.42 ? 800 : dens > 0.28 ? 700 : 400, dens, ink: bb ? bb.h : l.h };
}
function mergeLines(ts) {
  const L = ts.map((t) => { const bb = maskBox(t.mask, 128); return { ...t, mx0: t.x0 + bb.x, my0: t.y0 + bb.y, mx1: t.x0 + bb.x + bb.w, my1: t.y0 + bb.y + bb.h, rows: [bb.h] }; });
  const join = (a, b, rows) => {
    const x0 = Math.min(a.x0, b.x0), y0 = Math.min(a.y0, b.y0), x1 = Math.max(a.x0 + a.mask.width, b.x0 + b.mask.width), y1 = Math.max(a.y0 + a.mask.height, b.y0 + b.mask.height), m = cnv(x1 - x0, y1 - y0), mx = m.getContext('2d');
    mx.globalCompositeOperation = 'lighter'; mx.drawImage(a.mask, a.x0 - x0, a.y0 - y0); mx.drawImage(b.mask, b.x0 - x0, b.y0 - y0);
    return { ...a, x0, y0, mask: m, mx0: Math.min(a.mx0, b.mx0), my0: Math.min(a.my0, b.my0), mx1: Math.max(a.mx1, b.mx1), my1: Math.max(a.my1, b.my1), rows };
  };
  const pass = (test, rowsOf) => { let ch = true; while (ch) { ch = false; for (let i = 0; i < L.length && !ch; i++) for (let j = 0; j < L.length && !ch; j++) { if (i !== j && test(L[i], L[j])) { L[i] = join(L[i], L[j], rowsOf(L[i], L[j])); L.splice(j, 1); ch = true; } } } };
  const sameCol = (a, b, lim) => cdist(hex2rgb(a.color), hex2rgb(b.color)) < lim;
  pass((a, b) => { const ha = a.my1 - a.my0, hb = b.my1 - b.my0, vo = Math.min(a.my1, b.my1) - Math.max(a.my0, b.my0), gap = Math.max(a.mx0, b.mx0) - Math.min(a.mx1, b.mx1); return a.rows.length === 1 && b.rows.length === 1 && vo > Math.min(ha, hb) * 0.6 && Math.abs(ha - hb) / Math.max(ha, hb) < 0.35 && gap < Math.min(ha, hb) * 1.3 && sameCol(a, b, 60); }, (a, b) => [Math.max(a.my1, b.my1) - Math.min(a.my0, b.my0)]);
  pass((a, b) => { if (b.my0 < a.my0) return false; const ha = a.rows[a.rows.length - 1], hb = b.rows[0], gap = b.my0 - a.my1, ov = Math.min(a.mx1, b.mx1) - Math.max(a.mx0, b.mx0); return Math.abs(ha - hb) / Math.max(ha, hb) < 0.18 && sameCol(a, b, 40) && gap < Math.min(ha, hb) * 0.6 && gap > -Math.min(ha, hb) * 0.3 && ov > Math.min(a.mx1 - a.mx0, b.mx1 - b.mx0) * 0.3; }, (a, b) => [...a.rows, ...b.rows]);
  return L;
}
async function textLines(base) {
  const boxes = await detectText(base);
  return mergeLines(boxes.map((l) => ({ ...l, ...textStyle(base, l, 0.4, 0.4) })).filter((t) => t.dens > 0.04 && t.dens < 0.85 && maskBox(t.mask, 128)));
}

/* ---------- SAM: "לפלח הכול" ---------- */
async function samEverything(base, grid = 18) {
  prog('טוען מודל לזיהוי אובייקטים…');
  const enc = await session('samEnc', VENDOR + 'sam/enc.onnx'), dec = await session('samDec', VENDOR + 'sam/dec.onnx'), o = await ortLib();
  prog('ה-AI מנתח את התמונה…');
  const W = base.width, H = base.height, k = 1024 / Math.max(W, H), rw = Math.round(W * k), rh = Math.round(H * k);
  const c = cnv(1024, 1024), x = ctx2(c); x.imageSmoothingQuality = 'high'; x.drawImage(base, 0, 0, rw, rh);
  const d = x.getImageData(0, 0, 1024, 1024).data, n = 1024 * 1024, f = new Float32Array(3 * n), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let yy = 0; yy < 1024; yy++) for (let xx = 0; xx < 1024; xx++) { const i = yy * 1024 + xx; if (xx < rw && yy < rh) for (let ch = 0; ch < 3; ch++) f[ch * n + i] = (d[i * 4 + ch] / 255 - mean[ch]) / std[ch]; }
  const eo = await enc.run({ pixel_values: new o.Tensor('float32', f, [1, 3, 1024, 1024]) });
  const lw = Math.round(256 * rw / 1024), lh = Math.round(256 * rh / 1024), cov = new Uint8Array(lw * lh);
  const pts = []; for (let yy = 0; yy < grid; yy++) for (let xx = 0; xx < grid; xx++) pts.push([(xx + 0.5) / grid * rw, (yy + 0.5) / grid * rh]);
  const out = [];
  /* נקודות שכבר נמצאות בתוך אובייקט שזוהה מדולגות: מהיר יותר */
  const todo = pts.slice();
  while (todo.length) {
    const pend = todo.filter((p) => !cov[Math.min(lh - 1, Math.floor(p[1] / rh * lh)) * lw + Math.min(lw - 1, Math.floor(p[0] / rw * lw))]);
    if (!pend.length) break;
    prog('ה-AI מזהה אובייקטים… ' + Math.round((1 - pend.length / pts.length) * 100) + '%');
    const b = pend.slice(0, 48); b.forEach((p) => todo.splice(todo.indexOf(p), 1));
    const ip = new Float32Array(b.length * 2), il = new BigInt64Array(b.length).fill(1n);
    b.forEach((p, i) => { ip[i * 2] = p[0]; ip[i * 2 + 1] = p[1]; });
    const feeds = { input_points: new o.Tensor('float32', ip, [1, b.length, 1, 2]), input_labels: new o.Tensor('int64', il, [1, b.length, 1]) };
    for (const nm of dec.inputNames) if (eo[nm]) feeds[nm] = eo[nm];
    const r = await dec.run(feeds), PM = r.pred_masks.data, IOU = r.iou_scores.data;
    for (let j = 0; j < b.length; j++) {
      let bk = -1, ba = -1;
      for (let kk = 0; kk < 3; kk++) { if (IOU[j * 3 + kk] < 0.86) continue; let a = 0; const o2 = (j * 3 + kk) * 65536; for (let yy = 0; yy < lh; yy++) for (let xx = 0; xx < lw; xx++) if (PM[o2 + yy * 256 + xx] > 0) a++; if (a < lw * lh * 0.35 && a > ba) { ba = a; bk = kk; } }
      if (bk < 0) continue; const sc = IOU[j * 3 + bk];
      const off = (j * 3 + bk) * 65536, lg = new Float32Array(lw * lh); let a1 = 0, a0 = 0, nn = 0;
      for (let yy = 0; yy < lh; yy++) for (let xx = 0; xx < lw; xx++) { const v = PM[off + yy * 256 + xx]; lg[yy * lw + xx] = v; if (v > 1) a1++; if (v > -1) a0++; if (v > 0) nn++; }
      if (!a0 || a1 / a0 < 0.9) continue;
      out.push({ lg, n: nn, sc }); if (nn > lw * lh * 0.002) for (let i = 0; i < lg.length; i++) if (lg[i] > 0) cov[i] = 1;
    }
  }
  return { list: out, lw, lh };
}
function lowMask(o, lw) { const m = new Uint8Array(o.lg.length); let x0 = lw, y0 = 1e9, x1 = -1, y1 = -1; for (let i = 0; i < m.length; i++) if (o.lg[i] > 0) { m[i] = 1; const x = i % lw, y = (i - x) / lw; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } o.m = m; o.bb = [x0, y0, x1, y1]; return o; }
function overlap(a, b, lw) { const x0 = Math.max(a.bb[0], b.bb[0]), x1 = Math.min(a.bb[2], b.bb[2]), y0 = Math.max(a.bb[1], b.bb[1]), y1 = Math.min(a.bb[3], b.bb[3]); if (x0 > x1 || y0 > y1) return 0; let n = 0; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * lw + x; if (a.m[i] && b.m[i]) n++; } return n; }
function samToCanvas(o, lw, lh, W, H) { const c = cnv(lw, lh), x = ctx2(c), d = x.createImageData(lw, lh); for (let i = 0; i < o.lg.length; i++) d.data[i * 4 + 3] = 255 / (1 + Math.exp(-o.lg[i] * 2)); x.putImageData(d, 0, 0); const big = cnv(W, H), bx = ctx2(big); bx.imageSmoothingQuality = 'high'; bx.drawImage(c, 0, 0, W, H); const id = bx.getImageData(0, 0, W, H); for (let i = 3; i < id.data.length; i += 4) id.data[i] = Math.max(0, Math.min(255, (id.data[i] - 128) * 3 + 128)); bx.putImageData(id, 0, 0); return big; }

/* ---------- קצוות נקיים: מסנן מונחה (guided filter) שמצמיד את המסכה לגבולות האמיתיים בתמונה ---------- */
function boxSum(src, w, h, r) {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += src[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; } }
  const o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1); for (let x = 0; x < w; x++) { const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1); o[y * w + x] = (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / ((y1 - y0) * (x1 - x0)); } }
  return o;
}
function guided(I, p, w, h, r, eps) {
  const n = w * h, II = new Float32Array(n), Ip = new Float32Array(n);
  for (let i = 0; i < n; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * p[i]; }
  const mI = boxSum(I, w, h, r), mp = boxSum(p, w, h, r), mII = boxSum(II, w, h, r), mIp = boxSum(Ip, w, h, r), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { const v = mII[i] - mI[i] * mI[i], c = mIp[i] - mI[i] * mp[i]; A[i] = c / (v + eps); B[i] = mp[i] - A[i] * mI[i]; }
  const mA = boxSum(A, w, h, r), mB = boxSum(B, w, h, r), q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = mA[i] * I[i] + mB[i];
  return q;
}
function refineMask(m, base) {
  const b = maskBox(m, 20); if (!b) return m;
  const W = base.width, H = base.height, pad = Math.round(Math.max(b.w, b.h) * 0.08) + 6, x0 = Math.max(0, b.x - pad), y0 = Math.max(0, b.y - pad), x1 = Math.min(W, b.x + b.w + pad), y1 = Math.min(H, b.y + b.h + pad), w = x1 - x0, h = y1 - y0, n = w * h;
  const md = ctx2(m).getImageData(x0, y0, w, h), M = md.data, bd = ctx2(base).getImageData(x0, y0, w, h).data, R = new Float32Array(n), G = new Float32Array(n), Bc = new Float32Array(n), p = new Float32Array(n);
  for (let i = 0; i < n; i++) { R[i] = bd[i * 4] / 255; G[i] = bd[i * 4 + 1] / 255; Bc[i] = bd[i * 4 + 2] / 255; p[i] = M[i * 4 + 3] / 255; }
  const r = Math.max(2, Math.round(Math.max(W, H) / 400)), eps = 2e-3, q1 = guided(R, p, w, h, r, eps), q2 = guided(G, p, w, h, r, eps), q3 = guided(Bc, p, w, h, r, eps);
  for (let i = 0; i < n; i++) { const q = (q1[i] + q2[i] + q3[i]) / 3; M[i * 4 + 3] = Math.max(0, Math.min(255, ((q - 0.5) * 2.2 + 0.5) * 255)); }
  const o = cnv(W, H); ctx2(o).putImageData(md, x0, y0); return o;
}
/* הרחבת אזור המחיקה: כך שלא נשארים קצוות או צל קרוב שה-AI "ישלים" מהם את האובייקט */
function dilate(m, r) {
  const W = m.width, H = m.height, b = blurC(m, r), x = ctx2(b), d = x.getImageData(0, 0, W, H);
  for (let i = 3; i < d.data.length; i += 4) d.data[i] = d.data[i] > 6 ? 255 : 0;
  x.putImageData(d, 0, 0); return b;
}

/* צל של אובייקט: אזור כהה צמוד אליו, כהה יותר מהרקע שמסביב. נמחק יחד איתו כדי שלא יישאר כתם */
function withShadow(m, base, b) {
  const W = base.width, H = base.height, R = Math.round(Math.max(b.w, b.h) * 0.14 + 4);
  const near = ctx2(dilate(m, R)).getImageData(0, 0, W, H).data, far = ctx2(dilate(m, R * 2)).getImageData(0, 0, W, H).data, own = ctx2(m).getImageData(0, 0, W, H).data, d = ctx2(base).getImageData(0, 0, W, H).data;
  const x0 = Math.max(0, b.x - R * 2), y0 = Math.max(0, b.y - R * 2), x1 = Math.min(W, b.x + b.w + R * 2), y1 = Math.min(H, b.y + b.h + R * 2), ring = [];
  const L = (i) => d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  const ch = (i) => { const sm = d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2] + 1; return [d[i * 4] / sm, d[i * 4 + 1] / sm]; }; let cr = 0, cg = 0;
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const i = y * W + x; if (far[i * 4 + 3] && !near[i * 4 + 3]) { ring.push(L(i)); const c = ch(i); cr += c[0]; cg += c[1]; } }
  if (ring.length < 20) return m;
  cr /= ring.length; cg /= ring.length;
  ring.sort((a, c) => a - c); const med = ring[ring.length >> 1], lo = ring[Math.floor(ring.length * 0.1)], th = Math.min(med * 0.86, lo);
  const o = cnv(W, H), ox = ctx2(o), od = ox.createImageData(W, H); let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = y * W + x; if (own[i * 4 + 3] > 20 || (near[i * 4 + 3] && L(i) < th && L(i) > 8 && (() => { const c = ch(i); return Math.abs(c[0] - cr) + Math.abs(c[1] - cg) < 0.07; })())) { od.data[i * 4 + 3] = 255; n++; } }
  ox.putImageData(od, 0, 0); return o;
}

/* ---------- LaMa: שחזור הרקע שמאחורי מה שהוצא ---------- */
async function lamaFill(img, hole, label) {
  const W = img.width, H = img.height, hd = ctx2(hole).getImageData(0, 0, W, H).data;
  /* אזורים מחוברים של החור (ברזולוציה נמוכה לחיסכון) */
  const q = 4, gw = Math.ceil(W / q), gh = Math.ceil(H / q), g = new Uint8Array(gw * gh);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (hd[(y * W + x) * 4 + 3] > 16) g[Math.floor(y / q) * gw + Math.floor(x / q)] = 1;
  const lab = new Int32Array(gw * gh).fill(-1), regs = [], st = [];
  for (let i = 0; i < g.length; i++) {
    if (!g[i] || lab[i] >= 0) continue; let x0 = gw, y0 = gh, x1 = -1, y1 = -1; st.push(i); lab[i] = regs.length;
    while (st.length) { const j = st.pop(), jx = j % gw, jy = (j - jx) / gw; if (jx < x0) x0 = jx; if (jx > x1) x1 = jx; if (jy < y0) y0 = jy; if (jy > y1) y1 = jy;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const qx = jx + dx, qy = jy + dy; if (qx < 0 || qy < 0 || qx >= gw || qy >= gh) continue; const k = qy * gw + qx; if (g[k] && lab[k] < 0) { lab[k] = regs.length; st.push(k); } } }
    regs.push({ x0: x0 * q, y0: y0 * q, x1: Math.min(W, (x1 + 1) * q), y1: Math.min(H, (y1 + 1) * q) });
  }
  if (!regs.length) return img;
  /* אריחים ברזולוציה מלאה: חלון של 512 פיקסלים בלי הקטנה (כשהחור לא ענק), כדי שהשחזור יהיה חד ותואם לפרטי הצילום.
     כל אריח ממלא רק את "הליבה" שלו, ומה שכבר מולא באריח קודם משמש לו כהקשר, כך שאין תפרים בין אריחים */
  const S = 512, tiles = [];
  for (const r of regs) {
    const bw = r.x1 - r.x0, bh = r.y1 - r.y0, s = Math.min(Math.max(W, H), Math.max(S, Math.round(Math.min(bw, bh) * 2.6)));
    const sw = Math.min(W, s), sh = Math.min(H, s), mx = sw >= W ? 0 : Math.round(sw * 0.2), my = sh >= H ? 0 : Math.round(sh * 0.2), cw = sw - 2 * mx, chh = sh - 2 * my;
    for (let y = r.y0; ; y += chh) {
      for (let x = r.x0; ; x += cw) {
        const core = { x0: x, y0: y, x1: Math.min(x + cw, r.x1), y1: Math.min(y + chh, r.y1) };
        const wx = Math.round(Math.max(0, Math.min(W - sw, (core.x0 + core.x1) / 2 - sw / 2))), wy = Math.round(Math.max(0, Math.min(H - sh, (core.y0 + core.y1) / 2 - sh / 2)));
        tiles.push({ x: wx, y: wy, w: sw, h: sh, core });
        if (x + cw >= r.x1) break;
      }
      if (y + chh >= r.y1) break;
    }
  }
  const ses = await session('lama', LAMA_URL, 'מוריד מודל AI לשחזור רקע'), o = await ortLib();
  const out = cnv(W, H), ox = out.getContext('2d'); ox.drawImage(img, 0, 0);
  const rem = cnv(W, H), rx0 = rem.getContext('2d'); rx0.drawImage(hole, 0, 0);
  const pad = Math.max(1, Math.round(Math.max(W, H) / 900)), soft = blurC(hole, pad);
  for (let wi = 0; wi < tiles.length; wi++) {
    prog(label + (tiles.length > 1 ? ' (' + Math.round((wi + 1) / tiles.length * 100) + '%)' : '') + '…');
    const w = tiles[wi], k = Math.max(w.w, w.h) / S, ci = cnv(Math.min(S, Math.round(w.w / k)), Math.min(S, Math.round(w.h / k))), cx = ctx2(ci), cm = cnv(ci.width, ci.height), mxx = ctx2(cm), CW = ci.width, CH = ci.height;
    cx.imageSmoothingQuality = 'high'; cx.drawImage(out, w.x, w.y, w.w, w.h, 0, 0, CW, CH); mxx.drawImage(rem, w.x, w.y, w.w, w.h, 0, 0, CW, CH);
    /* המודל עובד על ריבוע 512: חלון לא ריבועי (תמונה צרה) מורחב בשיקוף */
    const id = cx.getImageData(0, 0, CW, CH).data, md = mxx.getImageData(0, 0, CW, CH).data, n = S * S, fi = new Float32Array(3 * n), fm = new Float32Array(n);
    let any = false;
    for (let yy = 0; yy < S; yy++) { const sy = yy < CH ? yy : Math.max(0, 2 * CH - 1 - yy); for (let xx = 0; xx < S; xx++) { const sx = xx < CW ? xx : Math.max(0, 2 * CW - 1 - xx), si = (sy * CW + sx) * 4, i = yy * S + xx, m = md[si + 3] > 8 ? 1 : 0; if (m) any = true; fm[i] = m; for (let c = 0; c < 3; c++) fi[c * n + i] = m ? 0 : id[si + c] / 255; } }
    if (!any) continue;
    const r = await ses.run({ image: new o.Tensor('float32', fi, [1, 3, S, S]), mask: new o.Tensor('float32', fm, [1, 1, S, S]) }), R = r[ses.outputNames[0]].data;
    const rc = cnv(CW, CH), rx = ctx2(rc), rd = rx.createImageData(CW, CH);
    for (let yy = 0; yy < CH; yy++) for (let xx = 0; xx < CW; xx++) { const i = yy * S + xx, q = (yy * CW + xx) * 4; for (let c = 0; c < 3; c++) rd.data[q + c] = Math.max(0, Math.min(255, R[c * n + i])); rd.data[q + 3] = 255; }
    rx.putImageData(rd, 0, 0);
    /* מדביקים רק בתוך החור ורק בליבת האריח, עם קצה רך בגבול החור */
    const c = w.core, ex = c.x0 - pad * 2, ey = c.y0 - pad * 2, ew = c.x1 - c.x0 + pad * 4, eh = c.y1 - c.y0 + pad * 4;
    const patch = cnv(w.w, w.h), px = patch.getContext('2d'); px.imageSmoothingQuality = 'high'; px.drawImage(rc, 0, 0, w.w, w.h);
    px.globalCompositeOperation = 'destination-in'; px.drawImage(soft, w.x, w.y, w.w, w.h, 0, 0, w.w, w.h);
    ox.save(); ox.beginPath(); ox.rect(ex, ey, ew, eh); ox.clip(); ox.drawImage(patch, w.x, w.y); ox.restore();
    rx0.clearRect(ex, ey, ew, eh);
  }
  return out;
}

/* ---------- הנושא בתמונה (BiRefNet Lite, רישיון MIT) ---------- */
const SUBJ_URL = 'https://huggingface.co/studioludens/birefnet-lite-512/resolve/main/onnx/model_fp16.onnx';
const DEPTH_URL = 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model_quantized.onnx';
function toBase(bmp) { const c = cnv(bmp.width, bmp.height); ctx2(c).drawImage(bmp, 0, 0); bmp.close && bmp.close(); return c; }
async function subject(base) {
  caches.open('mishtach-models').then((c) => c.delete('https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model_quantized.onnx')).catch(() => {}); /* מפנה את המודל הקודם מהזיכרון */
  const ses = await session('subj', SUBJ_URL, 'מוריד מודל AI לזיהוי הנושא'), o = await ortLib();
  prog('ה-AI מזהה את הנושא בתמונה…');
  const S = 512, c = cnv(S, S), x = ctx2(c); x.imageSmoothingQuality = 'high'; x.drawImage(base, 0, 0, S, S);
  const d = x.getImageData(0, 0, S, S).data, n = S * S, f = new Float32Array(3 * n), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let i = 0; i < n; i++) for (let ch = 0; ch < 3; ch++) f[ch * n + i] = (d[i * 4 + ch] / 255 - mean[ch]) / std[ch];
  const r = await ses.run({ [ses.inputNames[0]]: new o.Tensor('float32', f, [1, 3, S, S]) }), R = r[ses.outputNames[0]].data;
  const mc = cnv(S, S), mxx = ctx2(mc), md = mxx.createImageData(S, S); for (let i = 0; i < n; i++) md.data[i * 4 + 3] = 255 / (1 + Math.exp(-R[i]));
  mxx.putImageData(md, 0, 0);
  const m = cnv(base.width, base.height), mm = m.getContext('2d'); mm.imageSmoothingQuality = 'high'; mm.drawImage(mc, 0, 0, m.width, m.height); return m;
}
/* ---------- עומק (Depth Anything) ---------- */
async function depth(base) {
  const ses = await session('depth', DEPTH_URL, 'מוריד מודל AI לחישוב עומק'), o = await ortLib();
  prog('ה-AI מחשב עומק…');
  const W = base.width, H = base.height, k = 518 / Math.min(W, H), dw = Math.max(14, Math.round(W * k / 14) * 14), dh = Math.max(14, Math.round(H * k / 14) * 14);
  const c = cnv(dw, dh), x = ctx2(c); x.imageSmoothingQuality = 'high'; x.drawImage(base, 0, 0, dw, dh);
  const d = x.getImageData(0, 0, dw, dh).data, n = dw * dh, f = new Float32Array(3 * n), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let i = 0; i < n; i++) for (let ch = 0; ch < 3; ch++) f[ch * n + i] = (d[i * 4 + ch] / 255 - mean[ch]) / std[ch];
  const r = await ses.run({ [ses.inputNames[0]]: new o.Tensor('float32', f, [1, 3, dh, dw]) }), out = r[ses.outputNames[0]], R = out.data, ow = out.dims[out.dims.length - 1], oh = out.dims[out.dims.length - 2];
  let mn = Infinity, mx = -Infinity; for (let i = 0; i < R.length; i++) { if (R[i] < mn) mn = R[i]; if (R[i] > mx) mx = R[i]; }
  const dc = cnv(ow, oh), dx = ctx2(dc), dd = dx.createImageData(ow, oh); for (let i = 0; i < ow * oh; i++) { const v = (R[i] - mn) / (mx - mn || 1) * 255; dd.data[i * 4] = dd.data[i * 4 + 1] = dd.data[i * 4 + 2] = v; dd.data[i * 4 + 3] = 255; }
  dx.putImageData(dd, 0, 0);
  const m = cnv(W, H), mm = ctx2(m); mm.imageSmoothingQuality = 'high'; mm.drawImage(dc, 0, 0, W, H); return m;
}
async function focus(base, strength) {
  const W = base.width, H = base.height, D = ctx2(await depth(base)).getImageData(0, 0, W, H).data;
  prog('מחיל פוקוס…');
  let f = 0; { const v = []; for (let i = 0; i < D.length; i += 4 * 13) v.push(D[i]); v.sort((a, b) => a - b); f = v[Math.floor(v.length * 0.93)]; }
  const R = Math.max(2, Math.round(strength / 100 * Math.max(W, H) * 0.025)), L = [base, blurC(base, R / 3), blurC(base, R * 2 / 3), blurC(base, R)].map((c) => ctx2(c).getImageData(0, 0, W, H).data);
  const out = cnv(W, H), ox = ctx2(out), od = ox.createImageData(W, H), O = od.data;
  for (let i = 0; i < O.length; i += 4) { const t = Math.min(3, Math.max(0, (f - D[i]) / 255 * 3 * 2.2)), a = Math.floor(t), b = Math.min(3, a + 1), w = t - a; for (let k = 0; k < 4; k++) O[i + k] = L[a][i + k] * (1 - w) + L[b][i + k] * w; }
  ox.putImageData(od, 0, 0); return out;
}
function retouch(base, s) {
  prog('מחליק את העור…');
  const W = base.width, H = base.height, bx = ctx2(base), B = bx.getImageData(0, 0, W, H), P = B.data, sm = ctx2(blurC(base, Math.max(2, Math.round(Math.max(W, H) / 260)))).getImageData(0, 0, W, H).data;
  const mk0 = cnv(W, H), mx = ctx2(mk0), md = mx.createImageData(W, H), M = md.data;
  for (let i = 0; i < P.length; i += 4) { const r = P[i], g = P[i + 1], b = P[i + 2], cb = 128 - 0.169 * r - 0.331 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.419 * g - 0.081 * b; M[i + 3] = cr > 133 && cr < 178 && cb > 80 && cb < 132 && r > 70 && r > b ? 255 : 0; }
  mx.putImageData(md, 0, 0); const MS = ctx2(blurC(mk0, Math.max(2, Math.round(Math.max(W, H) / 200)))).getImageData(0, 0, W, H).data;
  let n = 0;
  for (let i = 0; i < P.length; i += 4) {
    const m = MS[i + 3] / 255; if (m < 0.02) continue; n++;
    const d = Math.abs(P[i] - sm[i]) + Math.abs(P[i + 1] - sm[i + 1]) + Math.abs(P[i + 2] - sm[i + 2]), w = s * m * Math.max(0, 1 - d / 120);
    for (let k = 0; k < 3; k++) P[i + k] = Math.min(255, (P[i + k] * (1 - w) + sm[i + k] * w) * (1 + 0.04 * s * m));
  }
  if (n < W * H * 0.005) return null;
  bx.putImageData(B, 0, 0); return base;
}

/* ---------- שכבות קסם ---------- */
async function layers(bmp) {
  const W = bmp.width, H = bmp.height, area = W * H, base = cnv(W, H); ctx2(base).drawImage(bmp, 0, 0); bmp.close && bmp.close();
  let lines = []; try { lines = await textLines(base); } catch (er) { console.error(er); }
  const textHole = cnv(W, H), th = textHole.getContext('2d');
  /* הרחבת מסכת הטקסט לפי גובה השורה: תופסת גם את קצוות האותיות המוחלקים וצל עדין, שלא יישאר "הד" של הטקסט */
  lines.forEach((t) => { const rh = t.rows && t.rows.length ? Math.min(...t.rows) : 20, r = Math.max(2, Math.round(Math.max(W, H) / 700), Math.round(rh * 0.09)); for (let a = 0; a < 16; a++) { const an = a / 16 * Math.PI * 2; for (const f of [0.5, 1]) th.drawImage(t.mask, t.x0 + Math.round(Math.cos(an) * r * f), t.y0 + Math.round(Math.sin(an) * r * f)); } th.drawImage(t.mask, t.x0, t.y0); });
  const tmk = cnv(W, H), tmx = tmk.getContext('2d'); tmx.drawImage(textHole, 0, 0); tmx.drawImage(blurC(textHole, Math.max(1.5, W / 700)), 0, 0); tmx.drawImage(blurC(textHole, Math.max(1.5, W / 700)), 0, 0);
  await drop('det');
  const { list, lw, lh } = await samEverything(base);
  await drop('samEnc', 'samDec');
  prog('מפריד לשכבות…');
  const la = lw * lh, tl = (() => { const c = cnv(lw, lh), x = ctx2(c); x.drawImage(tmk, 0, 0, lw, lh); const d = x.getImageData(0, 0, lw, lh).data, m = new Uint8Array(la); for (let i = 0; i < la; i++) m[i] = d[i * 4 + 3] > 60 ? 1 : 0; return m; })();
  const edges = (o) => (o.bb[0] <= 1) + (o.bb[1] <= 1) + (o.bb[2] >= lw - 2) + (o.bb[3] >= lh - 2);
  const cands = list.filter((o) => o.n > la * 0.0015 && o.n < la * 0.35).map((o) => lowMask(o, lw)).filter((o) => !(edges(o) >= 2 && o.n > la * 0.08) && edges(o) < 3).filter((o) => { let t = 0; for (let i = 0; i < la; i++) if (o.m[i] && tl[i]) t++; return t < o.n * 0.35; });
  cands.sort((a, b) => b.n * b.sc - a.n * a.sc);
  const keep = [];
  for (const o of cands) { if (keep.length >= 14) break; let dup = false; for (const k of keep) { const ov = overlap(o, k, lw); if (ov > o.n * 0.6 || ov > k.n * 0.8) { dup = true; break; } } if (!dup) keep.push(o); }
  prog('מנקה את קצוות השכבות…');
  const objs = keep.map((o) => refineMask(samToCanvas(o, lw, lh, W, H), base));
  if (!lines.length && !objs.length) return { W, H, empty: true };
  const clean = lines.length ? await lamaFill(base, tmk, 'משחזר את מה שמאחורי הטקסט') : base;
  const hole = cnv(W, H), hx = hole.getContext('2d'); objs.forEach((m) => { const b = maskBox(m, 20); if (!b) return; hx.drawImage(dilate(withShadow(m, base, b), Math.round(Math.max(W, H) * 0.005 + Math.max(b.w, b.h) * 0.025)), 0, 0); });
  const bg = objs.length ? await lamaFill(clean, hole, 'משחזר את הרקע') : clean;
  prog('מכין את השכבות…');
  const res = { W, H, bg: await bg.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), objs: [], texts: [] };
  for (const m of objs.map((m) => ({ m, b: maskBox(m, 20) })).filter((o) => o.b && o.b.n > area * 0.001).sort((a, b) => b.b.n - a.b.n)) {
    const c = cnv(m.b.w, m.b.h), x = c.getContext('2d'); x.drawImage(clean, -m.b.x, -m.b.y); x.globalCompositeOperation = 'destination-in'; x.drawImage(m.m, -m.b.x, -m.b.y);
    res.objs.push({ blob: await c.convertToBlob({ type: 'image/png' }), x: m.b.x, y: m.b.y, w: m.b.w, h: m.b.h });
  }
  for (const t of lines) {
    const bb = maskBox(t.mask, 10); if (!bb) continue;
    const c = cnv(bb.w, bb.h), x = c.getContext('2d'); x.drawImage(base, -(t.x0 + bb.x), -(t.y0 + bb.y)); x.globalCompositeOperation = 'destination-in'; x.drawImage(t.mask, -bb.x, -bb.y);
    res.texts.push({ blob: await c.convertToBlob({ type: 'image/png' }), x: t.x0 + bb.x, y: t.y0 + bb.y, w: bb.w, h: bb.h, color: t.color, weight: t.weight, rows: t.rows });
  }
  return res;
}

/* ---------- הגדלה וחידוד (Real-ESRGAN General x4v3, BSD-3) ---------- */
async function srSession() {
  if (SES.sr) return SES.sr; const o = await ortLib(), buf = new Uint8Array(await (await fetch(VENDOR + 'sr/realesr-general-x4v3.onnx')).arrayBuffer());
  if (self.navigator && navigator.gpu) { try { SES.sr = await o.InferenceSession.create(buf, { executionProviders: ['webgpu'] }); SES.srGpu = true; return SES.sr; } catch (e) { /* אין GPU מתאים: ממשיכים במעבד */ } }
  SES.sr = await o.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); SES.srGpu = false; return SES.sr;
}
async function upscale(base, factor) {
  prog('מכין את מודל ההגדלה…');
  let ses = await srSession(); const o = await ortLib();
  const W = base.width, H = base.height, d = ctx2(base).getImageData(0, 0, W, H).data;
  let alpha = false; for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { alpha = true; break; }
  const T = SES.srGpu ? 256 : 160, P = 12, out = cnv(W * 4, H * 4), ox = out.getContext('2d');
  const tiles = []; for (let y = 0; y < H; y += T) for (let x = 0; x < W; x += T) tiles.push([x, y]);
  for (let t = 0; t < tiles.length; t++) {
    const [x, y] = tiles[t], tw = Math.min(T, W - x), th = Math.min(T, H - y);
    const x0 = Math.max(0, x - P), y0 = Math.max(0, y - P), x1 = Math.min(W, x + tw + P), y1 = Math.min(H, y + th + P), w = x1 - x0, h = y1 - y0, n = w * h, f = new Float32Array(3 * n);
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) { const s = ((y0 + yy) * W + x0 + xx) * 4, q = yy * w + xx; f[q] = d[s] / 255; f[n + q] = d[s + 1] / 255; f[2 * n + q] = d[s + 2] / 255; }
    let r; try { r = await ses.run({ input: new o.Tensor('float32', f, [1, 3, h, w]) }); }
    catch (e) { if (!SES.srGpu) throw e; await drop('sr'); SES.srGpu = false; SES.sr = await o.InferenceSession.create(new Uint8Array(await (await fetch(VENDOR + 'sr/realesr-general-x4v3.onnx')).arrayBuffer()), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); ses = SES.sr; r = await ses.run({ input: new o.Tensor('float32', f, [1, 3, h, w]) }); }
    const R = r.output.data, W4 = w * 4, N4 = W4 * h * 4, cx = (x - x0) * 4, cy = (y - y0) * 4, cw = tw * 4, ch = th * 4, img = new ImageData(cw, ch), D = img.data;
    for (let yy = 0; yy < ch; yy++) for (let xx = 0; xx < cw; xx++) { const q = (cy + yy) * W4 + cx + xx, k = (yy * cw + xx) * 4; D[k] = Math.max(0, Math.min(255, R[q] * 255 + 0.5)); D[k + 1] = Math.max(0, Math.min(255, R[N4 + q] * 255 + 0.5)); D[k + 2] = Math.max(0, Math.min(255, R[2 * N4 + q] * 255 + 0.5)); D[k + 3] = 255; }
    ox.putImageData(img, x * 4, y * 4);
    prog('מגדיל ומחדד: ' + Math.round((t + 1) / tiles.length * 100) + '%');
  }
  let res = out;
  if (alpha) { const a = cnv(W * 4, H * 4), ax = a.getContext('2d'); ax.imageSmoothingQuality = 'high'; ax.drawImage(base, 0, 0, W * 4, H * 4); ox.globalCompositeOperation = 'destination-in'; ox.drawImage(a, 0, 0); ox.globalCompositeOperation = 'source-over'; }
  if (factor !== 4) { const r2 = cnv(W * factor, H * factor), rx = r2.getContext('2d'); rx.imageSmoothingQuality = 'high'; rx.drawImage(out, 0, 0, r2.width, r2.height); res = r2; }
  await drop('sr');
  return { img: await res.convertToBlob(alpha ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.93 }), w: res.width, h: res.height, gpu: SES.srGpu };
}
self.onmessage = async (ev) => {
  const m = ev.data; if (m.lamaUrl) LAMA_URL = m.lamaUrl;
  try {
    if (m.cmd === 'layers') self.postMessage({ type: 'done', res: await layers(m.bmp) });
    else if (m.cmd === 'fill') { const base = toBase(m.bmp), hole = toBase(m.mask), out = await lamaFill(base, hole, 'משחזר את האזור שסימנתם'); await drop('lama'); self.postMessage({ type: 'done', res: { img: await out.convertToBlob({ type: 'image/png' }) } }); }
    else if (m.cmd === 'subject') self.postMessage({ type: 'done', res: { mask: await (await subject(toBase(m.bmp))).convertToBlob({ type: 'image/png' }) } });
    else if (m.cmd === 'focus') self.postMessage({ type: 'done', res: { img: await (await focus(toBase(m.bmp), m.strength)).convertToBlob({ type: 'image/png' }) } });
    else if (m.cmd === 'upscale') self.postMessage({ type: 'done', res: await upscale(toBase(m.bmp), m.factor) });
    else if (m.cmd === 'retouch') { const r = retouch(toBase(m.bmp), m.s); self.postMessage({ type: 'done', res: { img: r ? await r.convertToBlob({ type: 'image/png' }) : null } }); }
  } catch (er) { console.error(er); self.postMessage({ type: 'error', msg: er && er.message ? er.message : String(er) }); }
};
