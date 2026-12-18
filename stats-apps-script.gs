/**
 * עלה סטודיו | שרת סטטיסטיקה בגיליון Google
 * הוראות: הרחבות ← Apps Script, מוחקים את הקוד שמופיע, מדביקים את הקוד הזה ושומרים.
 * ואז: פריסה ← פריסה חדשה ← אפליקציית אינטרנט (הפעלה בתור: אני, גישה: כל אחד).
 * את כתובת ה-exec מדביקים ב-STATS_URL בקובץ config.js.
 * שם המשתמש והסיסמה ההתחלתיים: admin / 1234 (מחליפים מיד מתוך דף המנהל).
 */
const SHEET = 'events';
const HEAD = ['time', 'day', 'device', 'type', 'a', 'b', 'c'];
const TYPES = ['open', 'install', 'login', 'act', 'admin', 'unadmin'];

function sheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET);
  if (!sh) { sh = ss.insertSheet(SHEET); sh.appendRow(HEAD); sh.setFrozenRows(1); }
  return sh;
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function props_() { return PropertiesService.getScriptProperties(); }
function user_() { return props_().getProperty('ADMIN_USER') || 'admin'; }
function pass_() { return props_().getProperty('ADMIN_PASS') || '1234'; }
function ok_(u, p) { return String(u || '').trim().toLowerCase() === user_().toLowerCase() && String(p) === pass_(); }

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
  const rows = (Array.isArray(d.batch) ? d.batch : []).slice(0, 200)
    .filter(function (r) { return Array.isArray(r) && r.length === 7 && TYPES.indexOf(String(r[3])) >= 0; })
    .map(function (r) { return r.map(function (v, i) { return i === 0 ? Number(v) || Date.now() : String(v).slice(0, 120); }); });
  if (!rows.length) return out_({ ok: true, n: 0 });
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try { const sh = sheet_(); sh.getRange(sh.getLastRow() + 1, 1, rows.length, 7).setValues(rows); }
  finally { lock.releaseLock(); }
  return out_({ ok: true, n: rows.length });
}

function doGet(e) {
  const p = e.parameter || {};
  if (p.action !== 'stats') return out_({ ok: true, service: 'canvas-stats' });
  if (!ok_(p.user, p.pass)) return out_({ ok: false, error: 'bad' });
  const sh = sheet_(), n = sh.getLastRow() - 1;
  const events = n > 0 ? sh.getRange(2, 1, n, 7).getValues() : [];
  return out_({ ok: true, events: events });
}
