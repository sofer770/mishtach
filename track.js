/* עלה סטודיו: כניסה עם Google, ספירת שימוש אנונימית ומכשיר מנהל. משותף לעורך, לדף הכניסה ולדף המנהל. */
(function () {
  const CFG = Object.assign({ GOOGLE_CLIENT_ID: '', STATS_URL: '' }, window.CANVAS_CONFIG || {});
  const P = 'canvas:';
  const st = {
    get(k, d) { try { const v = localStorage.getItem(P + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(P + k, JSON.stringify(v)); } catch (e) { /* מלא */ } },
    del(k) { try { localStorage.removeItem(P + k); } catch (e) { /* */ } }
  };
  // מייל המנהל נשמר כאן רק כטביעת אצבע (SHA-256), לא כטקסט גלוי
  const ADMIN_HASHES = ['062c764a49a58eb18649a09af7bdadeda2c1cd494d2531c8d6bc2e95778cc55f'];
  async function sha(t) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
  const emailHash = (em) => sha('canvas-admin:' + String(em || '').trim().toLowerCase());
  async function isAdminEmail(em) { return !!em && ADMIN_HASHES.includes(await emailHash(em)); }

  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const inFrame = () => { try { return window.self !== window.top; } catch (e) { return true; } };
  const gateOn = () => !!CFG.GOOGLE_CLIENT_ID && location.protocol === 'https:' && !inFrame();
  const user = () => st.get('user', null);
  const needLogin = () => gateOn() && !user();
  const isAdminDevice = () => !!st.get('adminDevice', false);
  function deviceId() { let d = st.get('did'); if (!d) { d = Date.now().toString(36) + Math.random().toString(36).slice(2, 10); st.set('did', d); } return d; }
  const devType = () => (/iPad|Tablet/i.test(navigator.userAgent) ? 'טאבלט' : /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'טלפון' : 'מחשב');
  const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  // אירוע: [זמן, יום, מכשיר, סוג, a, b, c]
  let q = [], tm = 0;
  function remember(ev) { const l = st.get('evlog', []); l.push(ev); st.set('evlog', l.slice(-3000)); }
  function log(type, a = '', b = '', c = '') {
    if (isAdminDevice()) return;
    const ev = [Date.now(), dayKey(), deviceId(), type, String(a).slice(0, 120), String(b).slice(0, 120), String(c).slice(0, 60)];
    remember(ev);
    if (!CFG.STATS_URL) return;
    q.push(ev); clearTimeout(tm);
    if (type === 'act') tm = setTimeout(flush, 2000); else flush();
  }
  function flush() {
    if (!CFG.STATS_URL || !q.length) return;
    const body = JSON.stringify({ batch: q }); q = [];
    try { if (navigator.sendBeacon && navigator.sendBeacon(CFG.STATS_URL, new Blob([body], { type: 'text/plain' }))) return; } catch (e) { /* */ }
    fetch(CFG.STATS_URL, { method: 'POST', mode: 'no-cors', body }).catch(() => {});
  }
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  addEventListener('pagehide', flush);

  // סימון מכשיר מנהל נרשם גם בגיליון, כך שכל האירועים של המכשיר (גם מלפני הסימון) לא נספרים
  function setAdminDevice(on) {
    if (on) st.set('adminDevice', true); else st.del('adminDevice');
    const ev = [Date.now(), dayKey(), deviceId(), on ? 'admin' : 'unadmin', '', '', ''];
    remember(ev);
    if (on) q = q.filter((e) => e[2] !== ev[2]);
    if (CFG.STATS_URL) { q.push(ev); flush(); }
  }
  function source() {
    const p = new URLSearchParams(location.search), s = p.get('src') || p.get('utm_source');
    if (s) return s.toLowerCase().slice(0, 40);
    try { const r = document.referrer && new URL(document.referrer); if (r && r.host && r.host !== location.host && !/accounts\.google/.test(r.host)) return r.host.replace(/^www\.|^m\.|^l\./, ''); } catch (e) { /* */ }
    return 'direct';
  }
  // "פתיחה" נספרת לכל היותר פעם ב-10 דקות לכל מכשיר
  function visit() {
    if (!st.get('src')) st.set('src', source());
    if (isAdminDevice()) return;
    const now = Date.now(), last = st.get('lastOpen', 0); st.set('lastOpen', now);
    if (now - last < 10 * 60 * 1000) return;
    const isNew = !st.get('did'); deviceId();
    const icon = isStandalone(); let inst = 0;
    if (icon && !st.get('instSeen')) { st.set('instSeen', 1); inst = 1; }
    log('open', st.get('src') || 'direct', devType(), (isNew ? 'n' : '') + (icon ? 'i' : '') + (inst ? 'I' : ''));
  }
  function installed() { if (!st.get('instSeen')) { st.set('instSeen', 1); log('install', st.get('src') || 'direct', devType()); } }
  const act = (name) => log('act', name);
  function logout() { st.del('user'); try { google.accounts.id.disableAutoSelect(); } catch (e) { /* */ } }

  window.CV = { CFG, st, sha, emailHash, isAdminEmail, dayKey, inFrame, gateOn, user, needLogin, isAdminDevice, deviceId, devType, isStandalone, log, flush, setAdminDevice, visit, installed, act, logout };
})();
