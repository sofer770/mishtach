/**
 * עלה סטודיו | שרת סטטיסטיקה ועדכונים במייל, בגיליון Google
 * הוראות: הרחבות ← Apps Script, מוחקים את הקוד שמופיע, מדביקים את הקוד הזה ושומרים.
 * ואז: פריסה ← פריסה חדשה ← אפליקציית אינטרנט (הפעלה בתור: אני, גישה: כל אחד).
 * את כתובת ה-exec מדביקים ב-STATS_URL בקובץ config.js.
 * עדכון קוד קיים: פריסה ← ניהול פריסות ← עריכה (סמל העיפרון) ← גרסה: "גרסה חדשה" ← פריסה. הכתובת לא משתנה.
 * שם המשתמש והסיסמה ההתחלתיים: admin / 1234 (מחליפים מיד מתוך דף המנהל).
 */
const VER = 10;
const SHEET = 'events';
const QUEUE = 'mail_queue';
const HEAD = ['time', 'day', 'device', 'type', 'a', 'b', 'c'];
const TYPES = ['open', 'install', 'login', 'act', 'admin', 'unadmin', 'consent'];
const SITE = 'https://sofer770.github.io/mishtach/';

function sheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET);
  if (!sh) { sh = ss.insertSheet(SHEET); sh.appendRow(HEAD); sh.setFrozenRows(1); }
  return sh;
}
function queue_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(QUEUE);
  if (!sh) { sh = ss.insertSheet(QUEUE); sh.appendRow(['campaign', 'email', 'name', 'status', 'time']); sh.setFrozenRows(1); }
  return sh;
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function props_() { return PropertiesService.getScriptProperties(); }
function user_() { return props_().getProperty('ADMIN_USER') || 'admin'; }
function pass_() { return props_().getProperty('ADMIN_PASS') || '1234'; }
function ok_(u, p) { return String(u || '').trim().toLowerCase() === user_().toLowerCase() && String(p) === pass_(); }
function secret_() {
  let s = props_().getProperty('UNSUB_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props_().setProperty('UNSUB_SECRET', s); }
  return s;
}
function token_(email) {
  const b = Utilities.computeHmacSha256Signature(String(email).toLowerCase(), secret_());
  return b.map(function (x) { return ('0' + (x & 255).toString(16)).slice(-2); }).join('').slice(0, 32);
}
function esc_(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function events_() { const sh = sheet_(), n = sh.getLastRow() - 1; return n > 0 ? sh.getRange(2, 1, n, 7).getValues() : []; }
function log_(type, a, b, c) { sheet_().appendRow([Date.now(), Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'), 'server', type, a || '', b || '', c || '']); }

/* מי הסכים לקבל עדכונים: ההחלטה האחרונה של כל מייל קובעת. הסרה מהמייל = לא מסכים */
function consentMap_() {
  const ev = events_().filter(function (e) { return e[3] === 'consent' || e[3] === 'unsub'; }).sort(function (a, b) { return a[0] - b[0]; });
  const m = {};
  ev.forEach(function (e) { const em = String(e[4]).toLowerCase(); if (em) m[em] = e[3] === 'consent' && String(e[5]) === '1'; });
  return m;
}

function doPost(e) {
  let d = {};
  try { d = JSON.parse((e.postData && e.postData.contents) || '{}'); } catch (err) { return out_({ ok: false }); }
  if (d.action === 'setpass') {
    if (!ok_(d.user, d.pass)) return out_({ ok: false, error: 'bad' });
    if (!d.newpass || String(d.newpass).length < 4) return out_({ ok: false, error: 'short' });
    if (d.newuser) props_().setProperty('ADMIN_USER', String(d.newuser).trim());
    props_().setProperty('ADMIN_PASS', String(d.newpass));
    return out_({ ok: true });
  }
  if (d.action === 'mail') return mail_(d);
  if (d.action === 'deluser') return delUser_(d);
  if (d.action === 'notify') { if (!ok_(d.user, d.pass)) return out_({ ok: false, error: 'bad' }); props_().setProperty('NOTIFY_NEW', d.on ? '1' : '0'); return out_({ ok: true, on: !!d.on }); }
  const rows = (Array.isArray(d.batch) ? d.batch : []).slice(0, 200)
    .filter(function (r) { return Array.isArray(r) && r.length === 7 && TYPES.indexOf(String(r[3])) >= 0; })
    .map(function (r) { return r.map(function (v, i) { return i === 0 ? Number(v) || Date.now() : String(v).slice(0, 120); }); });
  if (!rows.length) return out_({ ok: true, n: 0 });
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  let fresh = [];
  try {
    const logins = rows.filter(function (r) { return r[3] === 'login' && String(r[4]).indexOf('@') > 0; });
    if (logins.length) {
      const seen = {}; events_().forEach(function (e) { if (e[3] === 'login') seen[String(e[4]).toLowerCase()] = 1; });
      logins.forEach(function (r) { const em = String(r[4]).toLowerCase(); if (!seen[em]) { seen[em] = 1; fresh.push({ email: em, name: r[5] }); } });
    }
    const sh = sheet_(); sh.getRange(sh.getLastRow() + 1, 1, rows.length, 7).setValues(rows);
  }
  finally { lock.releaseLock(); }
  if (fresh.length) notifyNew_(fresh);
  return out_({ ok: true, n: rows.length });
}

function doGet(e) {
  const p = e.parameter || {};
  if (p.action === 'unsub') return unsub_(p);
  if (p.action === 'consent') return consent_(p);
  if (p.action !== 'stats') return out_({ ok: true, service: 'canvas-stats', ver: VER });
  if (!ok_(p.user, p.pass)) return out_({ ok: false, error: 'bad' });
  return out_({ ok: true, ver: VER, notify: props_().getProperty('NOTIFY_NEW') !== '0', events: events_(), mail: mailState_() });
}

/* מחיקת נרשם: כל השורות עם המייל שלו נמחקות מהגיליון ומתור המיילים.
   אם הוא הסיר את עצמו מהעדכונים, נשארת שורת הסרה אחת בלבד, כדי שלא יקבל מיילים גם אם ייכנס שוב לאפליקציה */
function delUser_(d) {
  if (!ok_(d.user, d.pass)) return out_({ ok: false, error: 'bad' });
  const em = String(d.email || '').trim().toLowerCase(); if (!em || em.indexOf('@') < 0) return out_({ ok: false, error: 'email' });
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let n = 0;
  try {
    const off = consentMap_()[em] === false, sh = sheet_(), rows = events_();
    const keep = rows.filter(function (r) { const hit = String(r[4]).toLowerCase() === em || (r[3] === 'act' && String(r[5]).toLowerCase() === em); if (hit) n++; return !hit; });
    if (n) { sh.getRange(2, 1, rows.length, 7).clearContent(); if (keep.length) sh.getRange(2, 1, keep.length, 7).setValues(keep); }
    if (off) log_('unsub', em, '', 'deleted');
    const q = queue_(), qn = q.getLastRow() - 1;
    if (qn > 0) { const qr = q.getRange(2, 1, qn, 5).getValues(), qk = qr.filter(function (r) { return String(r[1]).toLowerCase() !== em; });
      if (qk.length !== qr.length) { q.getRange(2, 1, qn, 5).clearContent(); if (qk.length) q.getRange(2, 1, qk.length, 5).setValues(qk); } }
  } finally { lock.releaseLock(); }
  return out_({ ok: true, removed: n });
}

/* מייל למנהל על כל נרשם חדש (כניסה ראשונה עם Google). אפשר לכבות מדף המנהל.
   אם נגמרה המכסה היומית, הנרשמים נשמרים בצד ונשלחים במייל אחד ברגע שיש שוב מכסה (בדיקה כל 6 שעות) */
function notifyNew_(fresh) {
  if (props_().getProperty('NOTIFY_NEW') === '0') return;
  let wait = []; try { wait = JSON.parse(props_().getProperty('NOTIFY_PENDING') || '[]'); } catch (err) { wait = []; }
  const now = Date.now(), list = wait.concat((fresh || []).map(function (u) { return { email: u.email, name: u.name || '', t: now }; }));
  if (!list.length) return;
  let ok = false;
  try {
    const to = Session.getEffectiveUser().getEmail();
    const L = list.filter(function (u) { return !to || u.email !== to.toLowerCase(); });
    if (!L.length) ok = true;
    else if (MailApp.getRemainingDailyQuota() > 0) {
      const fmt = function (t) { return Utilities.formatDate(new Date(t), Session.getScriptTimeZone(), 'dd.MM.yyyy, HH:mm'); };
      const F = "font-family:'Heebo',Arial,Helvetica,sans-serif;", one = L.length === 1;
      const html = '<!DOCTYPE html><html dir="rtl" lang="he"><body style="margin:0;background:#F4EFE7;padding:24px 12px">'
        + '<div dir="rtl" style="max-width:480px;margin:0 auto;background:#fff;border-radius:18px;padding:26px 24px;text-align:right;' + F + 'color:#1F2933">'
        + '<div style="font-size:34px;line-height:1">🎉</div>'
        + '<h1 style="margin:10px 0 16px;font-size:22px;color:#1F5E46">' + (one ? 'נרשם חדש לעלה סטודיו' : L.length + ' נרשמים חדשים לעלה סטודיו') + '</h1>'
        + L.map(function (u) { return '<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#EAF7F0;border-radius:14px;margin:0 0 10px"><tr><td style="padding:14px 18px;font-size:16px;line-height:1.9">'
          + (u.name ? '<b>שם:</b> ' + esc_(u.name) + '<br>' : '') + '<b>מייל:</b> <span dir="ltr">' + esc_(u.email) + '</span><br><b>נרשם:</b> ' + fmt(u.t) + '</td></tr></table>'; }).join('')
        + (wait.length ? '<p style="margin:6px 0 0;font-size:13px;color:#8A8F98">חלק מההודעות נשלחות באיחור כי המכסה היומית של המיילים נגמרה.</p>' : '')
        + '<p style="margin:20px 0 0"><a href="' + SITE + 'admin.html" style="display:inline-block;background:#2E8B66;color:#fff;text-decoration:none;font-weight:700;padding:11px 22px;border-radius:999px">לדף המנהל</a></p>'
        + '<p style="margin:18px 0 0;font-size:12px;color:#8A8F98">אפשר לכבות את ההודעות האלה בדף המנהל.</p></div></body></html>';
      MailApp.sendEmail({ to: to, subject: '🎉 ' + (one ? 'נרשם חדש: ' + (L[0].name || L[0].email) : L.length + ' נרשמים חדשים'), htmlBody: html,
        body: 'נרשמים חדשים לעלה סטודיו:\n' + L.map(function (u) { return (u.name ? u.name + ', ' : '') + u.email + ' (' + fmt(u.t) + ')'; }).join('\n'), name: 'עלה סטודיו' });
      ok = true;
    }
  } catch (err) { ok = false; }
  if (ok) { if (wait.length) props_().deleteProperty('NOTIFY_PENDING'); }
  else { props_().setProperty('NOTIFY_PENDING', JSON.stringify(list.slice(-150))); try { ensureTrigger_(true); } catch (err) { /* */ } }
}
function notifyWaiting_() { try { return JSON.parse(props_().getProperty('NOTIFY_PENDING') || '[]').length; } catch (err) { return 0; } }

/* ---------- עדכונים במייל ---------- */
function mailState_() {
  const q = queue_(), n = q.getLastRow() - 1, rows = n > 0 ? q.getRange(2, 1, n, 5).getValues() : [];
  const camps = {};
  rows.forEach(function (r) {
    const c = camps[r[0]] || (camps[r[0]] = { id: r[0], subject: '', sent: 0, pending: 0, skip: 0, last: 0, to: [] });
    if (r[3] === 'sent') { c.sent++; c.last = Math.max(c.last, Number(r[4]) || 0); c.to.push(String(r[1])); } else if (r[3] === 'skip') c.skip++; else c.pending++;
  });
  Object.keys(camps).forEach(function (id) { const s = props_().getProperty('camp_' + id); if (s) { try { camps[id].subject = JSON.parse(s).subject; } catch (err) { /* */ } } });
  let quota = -1; try { quota = MailApp.getRemainingDailyQuota(); } catch (err) { /* עוד לא אושרה הרשאה */ }
  return { quota: quota, owner: Session.getEffectiveUser().getEmail(), campaigns: Object.keys(camps).map(function (k) { return camps[k]; }) };
}

function html_(c, email, name) {
  const first = String(name || '').trim().split(/\s+/)[0] || '';
  const fill = function (t) { return esc_(t).replace(/\s*\{שם\}/g, first ? ' ' + esc_(first) : '').replace(/^ /, '').replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>'); };
  const paras = rich_(c.body, fill);
  const url = c.url || SITE;
  const unsub = link_('unsub', email), yes = link_('consent', email);
  return '<!DOCTYPE html><html dir="rtl" lang="he"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;700;800&display=swap" rel="stylesheet"><style>body,table,td,p,h1,h2,a,div,span,b{font-family:\'Heebo\',Arial,Helvetica,sans-serif}</style></head><body style="margin:0;background:#F4EFE6;font-family:\'Heebo\',Arial,Helvetica,sans-serif">'
    + '<div style="max-width:600px;margin:0 auto;padding:24px 14px" dir="rtl">'
    + '<div style="text-align:center;padding:8px 0 18px"><img src="' + SITE + 'icons/logo-mark.png" width="64" height="64" alt="" style="border-radius:16px"><div style="font-size:22px;font-weight:800;color:#174A37;margin-top:6px">עלה סטודיו</div><div style="font-size:14px;color:#2F8A68">עיצוב גרפי אישי</div></div>'
    + '<div style="background:#fff;border-radius:16px;padding:26px 24px;text-align:right">'
    + (c.img ? '<img src="' + esc_(c.img) + '" alt="" style="display:block;width:100%;height:auto;border-radius:12px;margin:0 0 22px">' : '')
    + (c.title ? '<h1 style="margin:0 0 16px;font-size:26px;font-weight:800;line-height:1.3;color:#174A37">' + fill(c.title) + '</h1>' : '')
    + paras
    + (c.invite
      ? '<div style="text-align:center;margin:14px 0 6px"><a href="' + yes + '" style="display:inline-block;background:#2F8A68;color:#fff;text-decoration:none;font-weight:bold;font-size:19px;padding:16px 34px;border-radius:999px">' + esc_(c.btn || 'כן, אשמח לקבל עדכונים') + '</a></div>'
        + '<p style="text-align:center;font-size:14px;margin:12px 0 0"><a href="' + esc_(url) + '" style="color:#2F8A68">לפתיחת עלה סטודיו</a></p>'
      : '<div style="text-align:center;margin:10px 0 4px"><a href="' + esc_(url) + '" style="display:inline-block;background:#2F8A68;color:#fff;text-decoration:none;font-weight:bold;font-size:17px;padding:13px 30px;border-radius:999px">' + esc_(c.btn || 'לנסות עכשיו') + '</a></div>')
    + '</div>'
    + (c.invite
      ? '<p style="font-size:12px;line-height:1.6;color:#6B7280;text-align:center;margin:18px 8px 0">קיבלת את המייל הזה כי נרשמת לעלה סטודיו. זו פנייה חד-פעמית: אם לא תאשרו, לא יישלחו אליכם מיילים נוספים.<br><a href="' + unsub + '" style="color:#6B7280">לא תודה, אל תשלחו לי מיילים</a></p>'
      : '<p style="font-size:12px;line-height:1.6;color:#6B7280;text-align:center;margin:18px 8px 0">קיבלת את המייל הזה כי נרשמת לעלה סטודיו.<br><a href="' + unsub + '" style="color:#6B7280">להסרה מרשימת העדכונים לחצו כאן</a></p>')
    + '</div></body></html>';
}
function rich_(body, fill) {
  var F = "font-family:'Heebo',Arial,Helvetica,sans-serif;", sec = 0;
  /* מפרקים לשורות לפי סוג: כותרת (##), קו (---), תמונה, רשימה, טקסט. כל מה שאחרי כותרת עד הכותרת הבאה נכנס לכרטיס צבעוני */
  var tp = function (l) { var s = l.trim(); if (!s) return ''; if (/^##\s+/.test(s)) return 'h'; if (s === '---') return 'r'; if (/^!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)$/.test(s) || /^https?:\/\/\S+\.(?:png|jpe?g|gif|webp)$/i.test(s)) return 'i'; if (/^[-•]\s+/.test(s)) return 'l'; return 't'; };
  var bl = [], cur = [], ty = null;
  String(body || '').split('\n').forEach(function (l) { var t = tp(l); if (!t) { if (cur.length) bl.push({ t: ty, L: cur }); cur = []; ty = null; return; }
    if (t === 'h' || t === 'r' || t === 'i' || t !== ty) { if (cur.length) bl.push({ t: ty, L: cur }); cur = []; }
    cur.push(l.trim()); ty = t; if (t === 'h' || t === 'r' || t === 'i') { bl.push({ t: t, L: cur }); cur = []; ty = null; } });
  if (cur.length) bl.push({ t: ty, L: cur });
  var one = function (b) {
    if (b.t === 'r') return '<hr style="border:0;border-top:1px solid #E4E7EB;margin:22px 0">';
    if (b.t === 'i') { var m = b.L[0].match(/\((https?:\/\/[^\s)]+)\)$/), u = m ? m[1] : b.L[0]; return '<img src="' + esc_(u) + '" alt="" width="100%" style="display:block;width:100%;height:auto;border-radius:12px;margin:2px 0 14px">'; }
    if (b.t === 'l') return '<table role="presentation" dir="rtl" cellpadding="0" cellspacing="0" style="margin:0 0 12px;border-collapse:collapse">' + b.L.map(function (l) { return '<tr><td style="vertical-align:top;padding:0 0 6px 10px;color:#2F8A68;font-size:13px;line-height:27px">●</td><td style="padding:0 0 6px;' + F + 'font-size:16px;line-height:1.7;color:#1F2933">' + fill(l.replace(/^[-•]\s+/, '')) + '</td></tr>'; }).join('') + '</table>';
    return '<p style="margin:0 0 14px;' + F + 'font-size:16px;line-height:1.7;color:#1F2933">' + b.L.map(fill).join('<br>') + '</p>';
  };
  var out = '';
  for (var i = 0; i < bl.length; i++) {
    var b = bl[i];
    if (b.t !== 'h') { out += one(b); continue; }
    var inner = ''; while (i + 1 < bl.length && bl[i + 1].t !== 'h' && bl[i + 1].t !== 'r') inner += one(bl[++i]);
    var k = sec++ % 4, bg = ['#FFF4E6', '#EEF5FF', '#F5EFFF', '#EAF7F0'][k], ac = ['#B4501C', '#1D4ED8', '#6D28D9', '#1F7A55'][k];
    out += '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;border-collapse:separate"><tr><td dir="rtl" style="background:' + bg + ';border-radius:18px;padding:20px 20px 6px;text-align:right">'
      + '<h2 style="margin:0 0 12px;' + F + 'font-size:21px;font-weight:800;line-height:1.35;color:' + ac + '">' + fill(b.L[0].replace(/^##\s+/, '')) + '</h2>' + inner + '</td></tr></table>';
  }
  return out;
}
function link_(action, email) { return ScriptApp.getService().getUrl() + '?action=' + action + '&e=' + encodeURIComponent(email) + '&t=' + token_(email); }
function subject_(c) { return (c.ad ? 'פרסומת: ' : '') + String(c.subject || 'עדכון מעלה סטודיו'); }
function plain_(c, email, name) {
  const first = String(name || '').trim().split(/\s+/)[0] || '';
  const unsub = link_('unsub', email);
  const tail = c.invite ? [(c.btn || 'כן, אשמח לקבל עדכונים') + ': ' + link_('consent', email), 'לפתיחת עלה סטודיו: ' + (c.url || SITE), '', 'זו פנייה חד-פעמית. לא תודה, אל תשלחו לי מיילים: ' + unsub]
    : [(c.btn || 'לנסות עכשיו') + ': ' + (c.url || SITE), '', 'להסרה מרשימת העדכונים: ' + unsub];
  const body = String(c.body || '').replace(/^##\s+/gm, '').replace(/^!\[[^\]]*\]\([^)]*\)\s*$/gm, '').replace(/^https?:\/\/\S+\.(png|jpe?g|gif|webp)\s*$/gim, '').replace(/^---$/gm, '').replace(/^\s*•\s+/gm, '- ').replace(/\n{3,}/g, '\n\n');
  return [c.title || '', body].concat(tail).join('\n\n').replace(/\*\*([^*\n]+?)\*\*/g, '$1').replace(/\s*\{שם\}/g, first ? ' ' + first : '');
}

function mail_(d) {
  if (!ok_(d.user, d.pass)) return out_({ ok: false, error: 'bad' });
  const c = d.c || {};
  if (c.invite) c.id = 'invite';
  if (!c.id || !c.subject || !c.body) return out_({ ok: false, error: 'missing' });
  if (d.test) {
    const me = Session.getEffectiveUser().getEmail();
    MailApp.sendEmail({ to: me, subject: '[ניסיון] ' + subject_(c), htmlBody: html_(c, me, d.name || ''), body: plain_(c, me, d.name || ''), name: 'עלה סטודיו' });
    return out_({ ok: true, test: me, mail: mailState_() });
  }
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    props_().setProperty('camp_' + c.id, JSON.stringify(c));
    const cm = consentMap_(), q = queue_(), n = q.getLastRow() - 1, have = {};
    (n > 0 ? q.getRange(2, 1, n, 2).getValues() : []).forEach(function (r) { if (r[0] === c.id) have[String(r[1]).toLowerCase()] = 1; });
    const add = (Array.isArray(d.to) ? d.to : []).filter(function (t) { const em = String(t.email || '').toLowerCase(); if (!em || have[em] || !(c.invite ? cm[em] === undefined : cm[em] !== false)) return false; have[em] = 1; return true; })
      .map(function (t) { return [c.id, String(t.email).toLowerCase(), String(t.name || '').slice(0, 80), '', '']; });
    if (add.length) q.getRange(q.getLastRow() + 1, 1, add.length, 5).setValues(add);
  } finally { lock.releaseLock(); }
  const r = sendQueue_();
  ensureTrigger_(r.pending > 0 || notifyWaiting_() > 0);
  return out_({ ok: true, sent: r.sent, pending: r.pending, mail: mailState_() });
}

/* שולח מהתור עד שנגמרת המכסה היומית. מה שנשאר נשלח אוטומטית למחרת */
function sendQueue_() {
  const q = queue_(), n = q.getLastRow() - 1;
  if (n < 1) return { sent: 0, pending: 0 };
  const rows = q.getRange(2, 1, n, 5).getValues(), cm = consentMap_(), camps = {};
  let sent = 0, pending = 0, quota = MailApp.getRemainingDailyQuota();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]; if (r[3]) continue;
    const em = String(r[1]).toLowerCase();
    let c = camps[r[0]];
    if (c === undefined) { try { c = JSON.parse(props_().getProperty('camp_' + r[0]) || 'null'); } catch (err) { c = null; } camps[r[0]] = c; }
    if (!c || (c.invite ? cm[em] !== undefined : cm[em] === false)) { q.getRange(i + 2, 4, 1, 2).setValues([['skip', Date.now()]]); continue; }
    if (quota < 1) { pending++; continue; }
    try {
      MailApp.sendEmail({ to: em, subject: subject_(c), htmlBody: html_(c, em, r[2]), body: plain_(c, em, r[2]), name: 'עלה סטודיו' });
      q.getRange(i + 2, 4, 1, 2).setValues([['sent', Date.now()]]); sent++; quota--;
    } catch (err) { pending++; quota = 0; }
  }
  return { sent: sent, pending: pending };
}
function resume_() { notifyNew_([]); const r = sendQueue_(); ensureTrigger_(r.pending > 0 || notifyWaiting_() > 0); }
function ensureTrigger_(need) {
  const ts = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'resume_'; });
  if (need && !ts.length) ScriptApp.newTrigger('resume_').timeBased().everyHours(6).create();
  if (!need) ts.forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

function unsub_(p) {
  const em = String(p.e || '').toLowerCase(), okk = em && String(p.t || '') === token_(em);
  if (okk) {
    const cm = consentMap_();
    if (cm[em] !== false) log_('unsub', em, '');
  }
  const msg = okk ? '<h1>הוסרת מרשימת העדכונים</h1><p>לא נשלח אליך יותר מייל עדכונים מעלה סטודיו.</p><p>האפליקציה ממשיכה לעבוד כרגיל. אם תתחרט, אפשר להירשם שוב מתפריט <b>קובץ</b> באפליקציה.</p>'
    : '<h1>הקישור אינו תקין</h1><p>ייתכן שהקישור נחתך. נסו ללחוץ שוב על הקישור שבמייל.</p>';
  return HtmlService.createHtmlOutput('<div dir="rtl" style="font-family:Arial,sans-serif;max-width:520px;margin:60px auto;padding:0 18px;text-align:center;color:#1F2933">' + msg + '<p><a href="' + SITE + '" style="color:#2F8A68;font-weight:bold">לעלה סטודיו</a></p></div>')
    .setTitle('עלה סטודיו - הסרה מרשימת העדכונים');
}

function page_(title, msg) {
  return HtmlService.createHtmlOutput('<meta name="viewport" content="width=device-width,initial-scale=1"><div dir="rtl" style="font-family:Arial,sans-serif;max-width:520px;margin:60px auto;padding:0 18px;text-align:center;color:#1F2933">' + msg + '<p><a href="' + SITE + '" style="color:#2F8A68;font-weight:bold">לעלה סטודיו</a></p></div>').setTitle(title);
}
function consent_(p) {
  const em = String(p.e || '').toLowerCase(), okk = em && String(p.t || '') === token_(em);
  if (okk && consentMap_()[em] !== true) log_('consent', em, '1', 'email');
  return page_('עלה סטודיו - עדכונים במייל', okk ? '<h1>תודה! 🌿</h1><p>נרשמת לקבלת עדכונים מעלה סטודיו. נשלח מייל קצר כשנוסיף כלים חדשים.</p><p>בכל מייל יש קישור להסרה, ואפשר להפסיק בכל רגע.</p>'
    : '<h1>הקישור אינו תקין</h1><p>ייתכן שהקישור נחתך. נסו ללחוץ שוב על הכפתור שבמייל.</p>');
}

/* מריצים פעם אחת מהעורך (בוחרים authorize ולוחצים "הפעלה") כדי לאשר שליחת מיילים */
function authorize() { MailApp.getRemainingDailyQuota(); ScriptApp.getProjectTriggers(); secret_(); Logger.log('ההרשאות אושרו. נותרו היום ' + MailApp.getRemainingDailyQuota() + ' מיילים.'); }
