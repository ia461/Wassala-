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
// netlify/functions/chargily-webhook.js
// - توقيع HMAC يتقارن بطريقة آمنة (timingSafeEqual)
// - المبلغ + السائقة + رقم الـ checkout لازم يطابقو وثيقة topups
// - تحديث الرصيد + الطلب فعملية وحدة (commit) مع شرط updateTime → ما يتزادش الرصيد جوج مرات
// Env Netlify: CHARGILY_SECRET_KEY, FIREBASE_SERVICE_ACCOUNT_B64 (ولا FIREBASE_SERVICE_ACCOUNT)
// ================================================================
function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a), 'utf8'), bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  const secretKey = process.env.CHARGILY_SECRET_KEY;
  const sig = event.headers['signature'] || event.headers['Signature'];
  if (!secretKey || !sig) return { statusCode: 401, body: 'Unauthorized' };

  const rawBody = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const expected = crypto.createHmac('sha256', secretKey).update(rawBody).digest('hex');
  if (!safeEqualHex(expected, sig)) return { statusCode: 401, body: 'Invalid signature' };

  let payload;
  try { payload = JSON.parse(rawBody); } catch (e) { return { statusCode: 400, body: 'Bad JSON' }; }
  if (payload.type !== 'checkout.paid') return { statusCode: 200, body: 'Ignored' };

  const checkout = payload.data || {};
  const meta = {};
  (Array.isArray(checkout.metadata) ? checkout.metadata : [checkout.metadata || {}]).forEach((m) => Object.assign(meta, m));
  const topupId = String(meta.topupId || '');
  const paidAmount = Number(checkout.amount);
  if (!/^[A-Za-z0-9]{10,40}$/.test(topupId) || !Number.isFinite(paidAmount)) return { statusCode: 400, body: 'Missing metadata' };
  if (String(checkout.currency || '').toLowerCase() !== 'dzd') return { statusCode: 400, body: 'Bad currency' };

  try {
    const token = await getAccessToken();
    for (let attempt = 0; attempt < 3; attempt++) {
      const topup = await fsGet(`topups/${topupId}`, token);
      if (!topup) return { statusCode: 404, body: 'Top-up not found' };
      const f = topup.fields || {};
      if (fsVal(f.status) === 'approved') return { statusCode: 200, body: 'Already processed' };
      const driverId = fsVal(f.driverId);
      const amount = fsVal(f.amount);
      if (fsVal(f.method) !== 'chargily' || fsVal(f.status) !== 'pending') return { statusCode: 409, body: 'Not payable' };
      if (fsVal(f.chargilyCheckoutId) !== String(checkout.id)) return { statusCode: 409, body: 'Checkout mismatch' };
      if (String(meta.driverId || '') !== driverId) return { statusCode: 409, body: 'Driver mismatch' };
      if (!Number.isInteger(amount) || paidAmount !== amount) return { statusCode: 409, body: 'Amount mismatch' };

      try {
        await fsCommit([
          {
            update: { name: `${DOC_ROOT}/topups/${topupId}`, fields: { status: { stringValue: 'approved' } } },
            updateMask: { fieldPaths: ['status'] },
            updateTransforms: [{ fieldPath: 'reviewedAt', setToServerValue: 'REQUEST_TIME' }],
            currentDocument: { updateTime: topup.updateTime },
          },
          {
            transform: {
              document: `${DOC_ROOT}/drivers/${driverId}`,
              fieldTransforms: [{ fieldPath: 'wallet.balance', increment: { integerValue: String(amount) } }],
            },
            currentDocument: { exists: true },
          },
        ], token);
        return { statusCode: 200, body: 'OK' };
      } catch (e) {
        // الطلب تبدل بين القراءة والكتابة (webhook مكرر) → نعاودو نقراو
        if (e.status === 400 || e.status === 409) continue;
        throw e;
      }
    }
    return { statusCode: 409, body: 'Conflict' };
  } catch (err) {
    console.error(err);
    return { statusCode: 500, body: 'Server error' };
  }
};
