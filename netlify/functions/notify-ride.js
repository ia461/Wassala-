// ================================================================
// netlify/functions/notify-ride.js
// كي راكبة تبعت طلب جديد، التطبيق يستدعي هاد الـ function باش تبعث إشعار push
// لكل السائقات المتصلات (online) اللي فعّلو الإشعارات.
// - لازم Firebase ID token فـ Authorization
// - الطلب لازم يكون ديال المتصلة، status=pending، وما تبعتش عليه الإشعار قبل (pushSentAt)
// Env: FIREBASE_SERVICE_ACCOUNT (ولا _B64) — نفس اللي تستعملو فـ create-checkout
// ================================================================
const crypto = require('crypto');
const PROJECT_ID = 'wassala';
const DOC_ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const FS_BASE = `https://firestore.googleapis.com/v1/${DOC_ROOT}`;
const WEB_API_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyAFtG_uEpg-oRX_hsycYx0zDWeoQ11f3hQ';
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
const TEXTS = {
  ar: { title: '🔔 طلب جديد' },
  fr: { title: '🔔 Nouvelle demande' },
  en: { title: '🔔 New request' },
};

function b64url(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function loadServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_B64
    ? Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_B64, 'base64').toString('utf8')
    : process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT missing');
  return JSON.parse(raw);
}
async function getAccessToken() {
  const sa = loadServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const input = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', exp: now + 3600, iat: now,
  }));
  const signer = crypto.createSign('RSA-SHA256'); signer.update(input); signer.end();
  const jwt = input + '.' + b64url(signer.sign(sa.private_key));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error('access_token failed: ' + JSON.stringify(data));
  return data.access_token;
}
async function verifyIdToken(idToken) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${WEB_API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const u = data.users && data.users[0];
  return u && !u.disabled ? u.localId : null;
}
function fsVal(f) {
  if (!f) return undefined;
  if ('stringValue' in f) return f.stringValue;
  if ('integerValue' in f) return Number(f.integerValue);
  if ('doubleValue' in f) return Number(f.doubleValue);
  if ('booleanValue' in f) return f.booleanValue;
  if ('timestampValue' in f) return f.timestampValue;
  return undefined;
}
async function fsGetDoc(path, token) {
  const res = await fetch(`${FS_BASE}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Firestore GET failed: ' + (await res.text()));
  return res.json();
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  const auth = event.headers.authorization || event.headers.Authorization || '';
  const idToken = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!idToken) return json(401, { error: 'Unauthorized' });
  let payload;
  try { payload = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad JSON' }); }
  const rideId = String(payload.rideId || '');
  if (!/^[A-Za-z0-9]{10,40}$/.test(rideId)) return json(400, { error: 'Bad rideId' });

  try {
    const uid = await verifyIdToken(idToken);
    if (!uid) return json(401, { error: 'Invalid session' });
    const token = await getAccessToken();

    const ride = await fsGetDoc(`rides/${rideId}`, token);
    if (!ride) return json(404, { error: 'Ride not found' });
    const f = ride.fields || {};
    if (fsVal(f.clientId) !== uid) return json(403, { error: 'Forbidden' });
    if (fsVal(f.status) !== 'pending') return json(409, { error: 'Ride not pending' });
    if (f.pushSentAt) return json(200, { sent: 0, note: 'already sent' });
    const created = Date.parse(fsVal(f.createdAt) || '');
    if (!created || Date.now() - created > 10 * 60 * 1000) return json(409, { error: 'Ride too old' });

    // نحجزو الإرسال (مرة وحدة بلا تكرار)
    const mark = await fetch(`${FS_BASE}:commit`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ writes: [{
        update: { name: `${DOC_ROOT}/rides/${rideId}`, fields: { pushSentAt: { timestampValue: new Date().toISOString() } } },
        updateMask: { fieldPaths: ['pushSentAt'] },
        currentDocument: { updateTime: ride.updateTime },
      }] }),
    });
    if (!mark.ok) return json(200, { sent: 0, note: 'raced' });

    // السائقات المتصلات
    const q = await fetch(`${FS_BASE}:runQuery`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ structuredQuery: {
        from: [{ collectionId: 'drivers' }],
        where: { fieldFilter: { field: { fieldPath: 'online' }, op: 'EQUAL', value: { booleanValue: true } } },
        limit: 200,
      } }),
    });
    const rows = await q.json();
    const ids = (Array.isArray(rows) ? rows : []).filter(r => r.document).map(r => r.document.name.split('/').pop()).filter(id => id !== uid);
    if (!ids.length) return json(200, { sent: 0, drivers: 0 });

    const bg = await fetch(`${FS_BASE}:batchGet`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ documents: ids.map(id => `${DOC_ROOT}/pushTokens/${id}`) }),
    });
    const got = await bg.json();
    const targets = (Array.isArray(got) ? got : []).filter(r => r.found).map(r => ({
      uid: r.found.name.split('/').pop(),
      token: fsVal(r.found.fields.token),
      lang: fsVal(r.found.fields.lang),
    })).filter(t => t.token);

    const price = fsVal(f.price);
    const dest = String(fsVal(f.destinationText) || '').slice(0, 80);
    let sent = 0;
    await Promise.all(targets.map(async (t) => {
      const lang = TEXTS[t.lang] ? t.lang : 'ar';
      const res = await fetch(`https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: {
          token: t.token,
          data: { title: TEXTS[lang].title, body: `${dest} · ${price} ${lang === 'ar' ? 'دج' : 'DA'}`, rideId },
          webpush: { headers: { Urgency: 'high', TTL: '120' } },
        } }),
      });
      if (res.ok) { sent++; return; }
      if (res.status === 404 || res.status === 400) { // token ميت
        await fetch(`${FS_BASE}/pushTokens/${t.uid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
      }
    }));
    return json(200, { sent, drivers: ids.length });
  } catch (e) {
    console.error('notify-ride error:', e && e.message);
    return json(500, { error: 'Server error' });
  }
};
