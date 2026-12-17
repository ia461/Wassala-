const crypto = require('crypto');
const PROJECT_ID = 'wassala';
const DOC_ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const FS_BASE = `https://firestore.googleapis.com/v1/${DOC_ROOT}`;

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function loadServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_B64
    ? Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_B64, 'base64').toString('utf8')
    : process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT(_B64) missing in Netlify env');
  return JSON.parse(raw);
}
async function getAccessToken() {
  const sa = loadServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const input = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore',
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
async function fsGet(path, token) {
  const res = await fetch(`${FS_BASE}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Firestore GET failed: ' + (await res.text()));
  return res.json();
}
function fsVal(f) {
  if (!f) return undefined;
  if ('stringValue' in f) return f.stringValue;
  if ('integerValue' in f) return Number(f.integerValue);
  if ('doubleValue' in f) return Number(f.doubleValue);
  if ('booleanValue' in f) return f.booleanValue;
  if ('nullValue' in f) return null;
  return undefined;
}
async function fsCommit(writes, token) {
  const res = await fetch(`${FS_BASE}:commit`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes }),
  });
  const text = await res.text();
  if (!res.ok) { const e = new Error('Firestore commit failed: ' + text); e.status = res.status; e.body = text; throw e; }
  return JSON.parse(text);
}

// ================================================================
// netlify/functions/create-checkout.js
// - لازم المستخدمة تكون داخلة (Firebase ID token فـ Authorization)
// - المبلغ يتقرا من وثيقة topups فـ Firestore (ماشي من المتصفح) باش ما يتبدلش
// - الطلب لازم يكون ديالها، method=chargily، status=pending
// Env Netlify: CHARGILY_SECRET_KEY, FIREBASE_SERVICE_ACCOUNT_B64 (ولا FIREBASE_SERVICE_ACCOUNT)
// اختياري: FIREBASE_WEB_API_KEY (إلا ماكانش، يستعمل المفتاح العام لي فـ index.html)
// ================================================================
// المفتاح test_sk_... يخدم على رابط test، و live_sk_... على الرابط الحقيقي (نكتشفو تلقائيا)
const CHARGILY_API_LIVE = 'https://pay.chargily.net/api/v2/checkouts';
const CHARGILY_API_TEST = 'https://pay.chargily.net/test/api/v2/checkouts';
const WEB_API_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyAFtG_uEpg-oRX_hsycYx0zDWeoQ11f3hQ';
// إعادة المحاولة: أحيانا DNS ديال Netlify يفشل مؤقتا (ENOTFOUND)
async function fetchRetry(url, opts, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fetch(url, opts); }
    catch (e) { last = e; await new Promise(r => setTimeout(r, 700 * (i + 1))); }
  }
  throw last;
}
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

async function verifyIdToken(idToken) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${WEB_API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const u = data.users && data.users[0];
  return u && !u.disabled ? u.localId : null;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  const secretKey = String(process.env.CHARGILY_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  const CHARGILY_API = /^test_/.test(secretKey) ? CHARGILY_API_TEST : CHARGILY_API_LIVE;
  if (!secretKey) return json(500, { error: 'CHARGILY_SECRET_KEY missing' });

  const auth = event.headers.authorization || event.headers.Authorization || '';
  const idToken = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!idToken) return json(401, { error: 'Unauthorized' });

  let payload;
  try { payload = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad JSON' }); }
  const topupId = String(payload.topupId || '');
  if (!/^[A-Za-z0-9]{10,40}$/.test(topupId)) return json(400, { error: 'Bad topupId' });

  let stage = 'verify-token';
  try {
    const uid = await verifyIdToken(idToken);
    if (!uid) return json(401, { error: 'Invalid session' });

    stage = 'google-oauth';
    const token = await getAccessToken();
    stage = 'read-topup';
    const topup = await fsGet(`topups/${topupId}`, token);
    if (!topup) return json(404, { error: 'Top-up not found' });
    const f = topup.fields || {};
    const amount = fsVal(f.amount);
    if (fsVal(f.driverId) !== uid) return json(403, { error: 'Forbidden' });
    if (fsVal(f.method) !== 'chargily' || fsVal(f.status) !== 'pending') return json(409, { error: 'Top-up not payable' });
    if (fsVal(f.chargilyCheckoutId)) return json(409, { error: 'Checkout already created' });
    if (!Number.isInteger(amount) || amount < 50 || amount > 1000000) return json(400, { error: 'Bad amount' });

    const siteUrl = process.env.URL; // Netlify كيعطيه أوتوماتيكيا (ما نثقوش فـ Host header)
    if (!siteUrl) return json(500, { error: 'Site URL missing' });

    stage = 'chargily-' + (/test/.test(CHARGILY_API) ? 'test' : 'live');
    // إذا .net ما تحلش (DNS) نجربو نفس المسار على .dz
    const altApi = CHARGILY_API.replace('pay.chargily.net', 'pay.chargily.dz');
    const callOpts = {
      method: 'POST',
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount, currency: 'dzd',
        success_url: `${siteUrl}/?payment=success`,
        failure_url: `${siteUrl}/?payment=failed`,
        webhook_endpoint: `${siteUrl}/api/chargily-webhook`,
        description: `Wassala top-up ${topupId}`,
        metadata: [{ topupId }, { driverId: uid }],
      }),
    };
    let res;
    try { res = await fetchRetry(CHARGILY_API, callOpts, 2); }
    catch (e1) { stage += '+dz'; res = await fetchRetry(altApi, callOpts, 2); }
    const data = await res.json();
    if (!res.ok || !data.id || !data.checkout_url) {
      console.error('Chargily error:', res.status, data);
      // تشخيص مؤقت: نرجعو سبب الرفض من Chargily (ماشي سر)
      const why = (data && (data.message || data.error)) ? String(data.message || data.error) : '';
      const fields = data && data.errors ? JSON.stringify(data.errors) : '';
      return json(502, { error: 'Chargily rejected the request', detail: `HTTP ${res.status} ${why} ${fields}`.trim().slice(0, 300) });
    }

    // نسجلو رقم الـ checkout فالطلب: الـ webhook يقبل غير هاذ الرقم بالضبط
    stage = 'save-checkout';
    await fsCommit([{
      update: { name: `${DOC_ROOT}/topups/${topupId}`, fields: { chargilyCheckoutId: { stringValue: String(data.id) } } },
      updateMask: { fieldPaths: ['chargilyCheckoutId'] },
      currentDocument: { updateTime: topup.updateTime },
    }], token);

    return json(200, { checkout_url: data.checkout_url });
  } catch (err) {
    console.error(err);
    return json(500, { error: 'Server error', detail: (`[${stage}] ` + String((err && err.message) || err) + (err && err.cause ? ' / ' + String(err.cause.code || err.cause.message || err.cause) : '')).slice(0, 250) });
  }
};
