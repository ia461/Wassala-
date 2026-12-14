// ================================================================
// netlify/functions/safety.js — ميزات الأمان (ملف واحد)
//   POST {action:'share-link', rideId}  + Bearer ID token  -> رابط تتبع مباشر (ركبتها/سائقتها فقط)
//   POST {action:'sos', alertId}        + Bearer ID token  -> push لكل الأدمن
//   GET  ?r=RIDE&t=TOKEN                                  -> بيانات التتبع (للأهل، بلا تسجيل دخول)
// الرابط محمي بتوقيع HMAC مشتق من service account (ما يحتاج متغير جديد).
// ================================================================
const crypto = require('crypto');
const PROJECT_ID = 'wassala';
const DB_URL = 'https://wassala-default-rtdb.europe-west1.firebasedatabase.app';
const DOC_ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const FS_BASE = `https://firestore.googleapis.com/v1/${DOC_ROOT}`;
const WEB_API_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyAFtG_uEpg-oRX_hsycYx0zDWeoQ11f3hQ';
const TRACK_MAX_AGE_MS = 6 * 60 * 60 * 1000;      // الرابط يخدم 6 ساعات من بداية الطلب
const ACTIVE = ['accepted', 'arrived', 'in_progress'];
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });
const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function sa() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_B64
    ? Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_B64, 'base64').toString('utf8') : process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT missing');
  return JSON.parse(raw);
}
const trackToken = (rideId) => crypto.createHmac('sha256', crypto.createHash('sha256').update('wassala-track|' + sa().private_key).digest())
  .update(String(rideId)).digest('base64url').slice(0, 32);
function safeEq(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }

async function accessToken() {
  const s = sa(), now = Math.floor(Date.now() / 1000);
  const input = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: s.client_email, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
  }));
  const sig = crypto.createSign('RSA-SHA256').update(input).sign(s.private_key);
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: input + '.' + b64url(sig) }) });
  const d = await res.json(); if (!res.ok) throw new Error('access_token failed'); return d.access_token;
}
async function verifyIdToken(idToken) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${WEB_API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
  if (!res.ok) return null; const d = await res.json(); const u = d.users && d.users[0]; return u && !u.disabled ? u.localId : null;
}
function v(f) {
  if (!f) return undefined;
  if ('stringValue' in f) return f.stringValue; if ('integerValue' in f) return Number(f.integerValue); if ('doubleValue' in f) return Number(f.doubleValue);
  if ('booleanValue' in f) return f.booleanValue; if ('timestampValue' in f) return f.timestampValue; if ('nullValue' in f) return null;
  if ('mapValue' in f) { const o = {}; for (const k in (f.mapValue.fields || {})) o[k] = v(f.mapValue.fields[k]); return o; }
  return undefined;
}
async function getDoc(path, token) {
  const res = await fetch(`${FS_BASE}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return null; if (!res.ok) throw new Error('Firestore GET failed'); return res.json();
}
const firstName = (s) => String(s || '').trim().split(/\s+/)[0].slice(0, 20);

// ---------- GET: تتبع للأهل ----------
async function handleTrack(q) {
  const r = String(q.r || ''), t = String(q.t || '');
  if (!/^[A-Za-z0-9]{10,40}$/.test(r) || !t) return json(400, { error: 'bad' });
  if (!safeEq(t, trackToken(r))) return json(403, { error: 'forbidden' });
  const token = await accessToken();
  const doc = await getDoc(`rides/${r}`, token);
  if (!doc) return json(404, { error: 'not found' });
  const f = doc.fields || {};
  const status = v(f.status);
  const created = Date.parse(v(f.createdAt) || '');
  if (!created || Date.now() - created > TRACK_MAX_AGE_MS) return json(200, { ended: true, status });
  const out = {
    status, ended: !ACTIVE.includes(status) && status !== 'pending',
    clientName: firstName(v(f.clientName)), driverName: firstName(v(f.driverName)),
    pickupText: String(v(f.pickupText) || '').slice(0, 120), destinationText: String(v(f.destinationText) || '').slice(0, 120),
    destination: v(f.destination) || null, withChildren: !!v(f.withChildren), loc: null,
  };
  const driverId = v(f.driverId);
  if (driverId && ACTIVE.includes(status)) {
    try {
      const lr = await fetch(`${DB_URL}/liveLocations/${encodeURIComponent(driverId)}.json?access_token=${token}`);
      if (lr.ok) { const l = await lr.json(); if (l && Number.isFinite(l.lat) && Number.isFinite(l.lng)) out.loc = { lat: l.lat, lng: l.lng, updatedAt: l.updatedAt || null }; }
    } catch (e) { /* نكملو بلا موقع */ }
  }
  return json(200, out);
}

// ---------- POST ----------
async function fcmSend(token, tk, data) {
  return fetch(`https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token: tk, data, webpush: { headers: { Urgency: 'high', TTL: '300' } } } }),
  });
}
async function handleSos(uid, alertId, token) {
  const a = await getDoc(`alerts/${alertId}`, token);
  if (!a) return json(404, { error: 'not found' });
  const f = a.fields || {};
  if (v(f.uid) !== uid || v(f.status) !== 'open') return json(403, { error: 'forbidden' });
  if (f.pushSentAt) return json(200, { sent: 0 });
  const created = Date.parse(v(f.createdAt) || ''); if (!created || Date.now() - created > 10 * 60 * 1000) return json(409, { error: 'too old' });
  const mark = await fetch(`${FS_BASE}:commit`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes: [{ update: { name: `${DOC_ROOT}/alerts/${alertId}`, fields: { pushSentAt: { timestampValue: new Date().toISOString() } } },
      updateMask: { fieldPaths: ['pushSentAt'] }, currentDocument: { updateTime: a.updateTime } }] }) });
  if (!mark.ok) return json(200, { sent: 0 });
  const q = await fetch(`${FS_BASE}:runQuery`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'users' }], limit: 20,
      where: { fieldFilter: { field: { fieldPath: 'roles.admin' }, op: 'EQUAL', value: { booleanValue: true } } } } }) });
  const rows = await q.json();
  const ids = (Array.isArray(rows) ? rows : []).filter(r => r.document).map(r => r.document.name.split('/').pop());
  if (!ids.length) return json(200, { sent: 0 });
  const bg = await fetch(`${FS_BASE}:batchGet`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ documents: ids.map(id => `${DOC_ROOT}/pushTokens/${id}`) }) });
  const got = await bg.json();
  const toks = (Array.isArray(got) ? got : []).filter(r => r.found).map(r => ({ uid: r.found.name.split('/').pop(), t: v(r.found.fields.token) })).filter(x => x.t);
  const body = `${String(v(f.name) || '').slice(0, 40)} · ${String(v(f.phone) || '').slice(0, 20)}`;
  let sent = 0;
  await Promise.all(toks.map(async (x) => {
    const res = await fcmSend(token, x.t, { title: '🚨 SOS — Wassala', body, alertId });
    if (res.ok) sent++; else if (res.status === 404 || res.status === 400) await fetch(`${FS_BASE}/pushTokens/${x.uid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  }));
  return json(200, { sent });
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'GET') return await handleTrack(event.queryStringParameters || {});
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
    const auth = event.headers.authorization || event.headers.Authorization || '';
    const idToken = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!idToken) return json(401, { error: 'Unauthorized' });
    let p; try { p = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad JSON' }); }
    const uid = await verifyIdToken(idToken);
    if (!uid) return json(401, { error: 'Invalid session' });
    const token = await accessToken();
    if (p.action === 'share-link') {
      const rideId = String(p.rideId || '');
      if (!/^[A-Za-z0-9]{10,40}$/.test(rideId)) return json(400, { error: 'Bad rideId' });
      const doc = await getDoc(`rides/${rideId}`, token);
      if (!doc) return json(404, { error: 'not found' });
      const f = doc.fields || {};
      if (v(f.clientId) !== uid && v(f.driverId) !== uid) return json(403, { error: 'Forbidden' });
      const base = process.env.URL || '';
      return json(200, { url: `${base}/track.html?r=${rideId}&t=${trackToken(rideId)}` });
    }
    if (p.action === 'sos') {
      const alertId = String(p.alertId || '');
      if (!/^[A-Za-z0-9]{10,40}$/.test(alertId)) return json(400, { error: 'Bad alertId' });
      return await handleSos(uid, alertId, token);
    }
    return json(400, { error: 'Unknown action' });
  } catch (e) {
    console.error('safety error:', e && e.message);
    return json(500, { error: 'Server error' });
  }
};
