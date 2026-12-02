import catalog from './catalog.json' with { type: 'json' };

const encoder = new TextEncoder();
const projectKeysUrl = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let keys;
let googleToken;
let healthCheck;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function decode(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}

function encode(value) {
  return btoa(String.fromCharCode(...value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function encodeJSON(value) {
  return encode(encoder.encode(JSON.stringify(value)));
}

async function authenticate(request, project) {
  const bearer = request.headers.get('Authorization') ?? '';
  const token = bearer.match(/^Bearer ([\w.-]{1,8192})$/)?.[1];
  const invalid = () => new ApiError(401, 'A valid Firebase session is required.');
  if (!token) throw invalid();
  let header, claims, signature, signed;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) throw invalid();
    const [head, body, mac] = parts;
    const decoder = new TextDecoder();
    header = JSON.parse(decoder.decode(decode(head)));
    claims = JSON.parse(decoder.decode(decode(body)));
    signature = decode(mac);
    signed = encoder.encode(head + '.' + body);
  } catch {
    throw invalid();
  }

  const now = Math.floor(Date.now() / 1000);
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' ||
      claims?.aud !== project || claims.iss !== 'https://securetoken.google.com/' + project ||
      !Number.isInteger(claims.exp) || claims.exp <= now ||
      !Number.isInteger(claims.iat) || claims.iat > now + 5 ||
      !Number.isInteger(claims.auth_time) || claims.auth_time > now + 5 ||
      typeof claims.sub !== 'string' || !/^[\w-]{1,128}$/.test(claims.sub)) throw invalid();

  if (!keys || keys.until <= now) {
    const response = await fetch(projectKeysUrl);
    if (!response.ok) throw new ApiError(503, 'Token verification is temporarily unavailable.');
    const ttl = Number(response.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1] ?? 60);
    const { keys: publicKeys } = await response.json();
    keys = { until: now + ttl, values: publicKeys };
  }
  const jwk = keys.values.find(key => key.kid === header.kid);
  if (!jwk) throw invalid();
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  if (!await crypto.subtle.verify(algorithm, key, signature, signed)) throw invalid();
  const fullName = typeof claims.name === 'string' ? claims.name.trim().slice(0, 120) : '';
  return { uid: claims.sub, fullName };
}

async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (googleToken?.project === env.FIREBASE_PROJECT_ID && googleToken.expiry > now + 60) {
    return googleToken.value;
  }
  const account = JSON.parse(env.FIRESTORE_SERVICE_ACCOUNT);
  if (account.project_id !== env.FIREBASE_PROJECT_ID) throw new Error('Firestore credential project mismatch');
  const keyBytes = decode(account.private_key.replace(/-----[^-]+-----|\s/g, ''));
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('pkcs8', keyBytes, algorithm, false, ['sign']);
  const audience = 'https://oauth2.googleapis.com/token';
  const signed = encodeJSON({ alg: 'RS256', typ: 'JWT' }) + '.' + encodeJSON({
    iss: account.client_email,
    aud: audience,
    scope: 'https://www.googleapis.com/auth/datastore',
    iat: now,
    exp: now + 3600,
  });
  const signature = await crypto.subtle.sign(algorithm, key, encoder.encode(signed));
  const response = await fetch(audience, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signed + '.' + encode(new Uint8Array(signature)),
    }),
  });
  if (!response.ok) throw new Error('Firestore credential exchange failed');
  const token = await response.json();
  googleToken = { project: env.FIREBASE_PROJECT_ID, value: token.access_token, expiry: now + token.expires_in };
  return googleToken.value;
}

function firestore(env, token) {
  const documents = 'projects/' + env.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
  return {
    name: path => documents + '/' + path,
    async request(path, body) {
      const headers = { Authorization: 'Bearer ' + token };
      const options = body === undefined ? { headers } : {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      };
      const response = await fetch('https://firestore.googleapis.com/v1/' + documents + path, options);
      if (response.status === 404 && body === undefined) return null;
      const result = await response.json();
      if (!response.ok) {
        const error = new Error('Firestore request failed');
        error.conflict = ['ABORTED', 'ALREADY_EXISTS', 'FAILED_PRECONDITION'].includes(result.error?.status);
        throw error;
      }
      return result;
    },
  };
}

const integer = value => ({ integerValue: String(value) });
const string = value => ({ stringValue: value });

function periods(date) {
  const week = new Date(date);
  week.setUTCDate(week.getUTCDate() - ((week.getUTCDay() + 6) % 7));
  return {
    global: 'global',
    weekly: 'week-' + week.toISOString().slice(0, 10),
    monthly: 'month-' + date.toISOString().slice(0, 7),
  };
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return encode(new Uint8Array(bytes));
}

export function grade(source, answers) {
  if (typeof source !== 'string' || !Object.hasOwn(catalog, source) ||
      !answers || typeof answers !== 'object' || Array.isArray(answers)) {
    throw new ApiError(400, 'Invalid quiz submission.');
  }
  const entries = Object.entries(answers);
  if (!entries.length || entries.length > 250 || entries.some(([id, value]) =>
    id.length > 200 || !(typeof value === 'boolean' || Number.isInteger(value)))) {
    throw new ApiError(400, 'Invalid quiz answers.');
  }
  return entries.filter(([id, value]) =>
    Object.hasOwn(catalog[source], id) &&
    (source === 'mock_interview' ? value === true : value === catalog[source][id])
  ).map(([id]) => id);
}

async function submit(db, user, { source, answers }) {
  const credited = grade(source, answers);
  const receiptId = await digest(JSON.stringify([source, Object.entries(answers).sort()]));
  const profile = 'profiles/' + user.uid;
  const receipt = profile + '/results/' + receiptId;
  const creditPaths = await Promise.all(credited.map(async id =>
    profile + '/credits/' + await digest(source + '\0' + id)
  ));
  for (let attempt = 0; attempt < 3; attempt++) {
    const records = await db.request(':batchGet', {
      documents: [receipt, ...creditPaths].map(db.name),
    });
    const stored = new Set(records.flatMap(row => row.found ? [row.found.name] : []));
    if (stored.has(db.name(receipt))) return { awarded: 0 };
    const newCredits = creditPaths.filter(path => !stored.has(db.name(path)));
    const now = new Date();
    const updatedAt = { timestampValue: now.toISOString() };
    const create = (path, fields) => ({
      update: { name: db.name(path), fields },
      currentDocument: { exists: false },
    });
    const writes = [
      {
        update: { name: db.name(profile), fields: { fullName: string(user.fullName), updatedAt } },
        updateMask: { fieldPaths: ['fullName', 'updatedAt'] },
      },
      create(receipt, {
        source: string(source), answered: integer(Object.keys(answers).length),
        correct: integer(credited.length), awarded: integer(newCredits.length), updatedAt,
      }),
      ...newCredits.map(path => create(path, { source: string(source), updatedAt })),
      ...(newCredits.length ? Object.values(periods(now)).map(period => ({
        update: {
          name: db.name('leaderboards/' + period + '/scores/' + user.uid),
          fields: { fullName: string(user.fullName) },
        },
        updateMask: { fieldPaths: ['fullName'] },
        updateTransforms: [{ fieldPath: 'points', increment: integer(newCredits.length) }],
      })) : []),
    ];
    try {
      await db.request(':commit', { writes });
      return { awarded: newCredits.length };
    } catch (error) {
      if (!error.conflict || attempt === 2) throw error;
    }
  }
}

async function rankings(db, user, period) {
  const available = periods(new Date());
  if (!Object.hasOwn(available, period)) throw new ApiError(400, 'Unknown ranking period.');
  const path = '/leaderboards/' + available[period];
  const from = [{ collectionId: 'scores' }];
  const [rows, own] = await Promise.all([
    db.request(path + ':runQuery', {
      structuredQuery: {
        from,
        orderBy: [{ field: { fieldPath: 'points' }, direction: 'DESCENDING' }],
        limit: 10,
      },
    }),
    db.request(path + '/scores/' + user.uid),
  ]);
  const scores = rows.flatMap(row => row.document ? [row.document] : []);
  const points = doc => Number(doc.fields.points.integerValue);
  function row(doc, rank) {
    const isYou = doc.name.endsWith('/' + user.uid);
    return {
      full_name: isYou ? user.fullName : doc.fields.fullName?.stringValue ?? '',
      points: points(doc), rank, is_you: isYou,
    };
  }
  let rank = 0;
  const result = scores.map((doc, index) => {
    if (index === 0 || points(doc) !== points(scores[index - 1])) rank = index + 1;
    return row(doc, rank);
  });
  if (own && !result.some(entry => entry.is_you)) {
    const counts = await db.request(path + ':runAggregationQuery', {
      structuredAggregationQuery: {
        structuredQuery: {
          from,
          where: { fieldFilter: { field: { fieldPath: 'points' }, op: 'GREATER_THAN', value: integer(points(own)) } },
        },
        aggregations: [{ alias: 'ahead', count: {} }],
      },
    });
    const count = counts.find(entry => entry.result)?.result.aggregateFields.ahead.integerValue;
    result.push(row(own, 1 + Number(count ?? 0)));
  }
  return result;
}

async function checkFirestore(env) {
  const now = Date.now();
  if (healthCheck?.project === env.FIREBASE_PROJECT_ID && healthCheck.until > now) {
    return healthCheck.ready;
  }
  const ready = (async () => {
    try {
      const db = firestore(env, await accessToken(env));
      await Promise.all(Object.values(periods(new Date())).map(period =>
        db.request('/leaderboards/' + period + ':runQuery', {
          structuredQuery: {
            from: [{ collectionId: 'scores' }],
            select: { fields: [{ fieldPath: 'points' }] },
            orderBy: [{ field: { fieldPath: 'points' }, direction: 'DESCENDING' }],
            limit: 1,
          },
        })
      ));
      return true;
    } catch {
      return false;
    }
  })();
  healthCheck = { project: env.FIREBASE_PROJECT_ID, until: now + 60000, ready };
  return ready;
}

async function syncProgress(db, user, { entries }) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new ApiError(400, 'Invalid learning progress.');
  }
  const updates = Object.entries(entries);
  if (updates.length > 5000 || updates.some(([key, timestamp]) =>
    !/^(lesson|reset):[^\x00-\x1f]{1,200}$/.test(key) ||
    !Number.isSafeInteger(timestamp) || timestamp < 0 ||
    timestamp > Date.now() + 300000
  )) throw new ApiError(400, 'Invalid learning progress.');
  const path = '/profiles/' + user.uid;
  for (let attempt = 0; attempt < 3; attempt++) {
    const profile = await db.request(path);
    const progress = JSON.parse(profile?.fields?.learningProgress?.stringValue ?? '{}');
    let changed = !profile || profile.fields.fullName?.stringValue !== user.fullName;
    for (const [key, timestamp] of updates) {
      if (timestamp <= (progress[key] ?? -1)) continue;
      progress[key] = timestamp;
      changed = true;
    }
    if (!changed) return progress;
    const snapshot = JSON.stringify(progress);
    if (encoder.encode(snapshot).length > 60000) {
      throw new ApiError(413, 'Learning progress exceeds the storage limit.');
    }
    try {
      await db.request(':commit', { writes: [{
        update: {
          name: db.name(path.slice(1)),
          fields: { fullName: string(user.fullName), learningProgress: string(snapshot) },
        },
        updateMask: { fieldPaths: ['fullName', 'learningProgress'] },
        currentDocument: profile ? { updateTime: profile.updateTime } : { exists: false },
      }] });
      return progress;
    } catch (error) {
      if (!error.conflict || attempt === 2) throw error;
    }
  }
}

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, 'A JSON body is required.');
  const decoder = new TextDecoder();
  let length = 0;
  let body = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 65536) {
        await reader.cancel();
        throw new ApiError(413, 'Request body is too large.');
      }
      body += decoder.decode(value, { stream: true });
    }
    const data = JSON.parse(body + decoder.decode());
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'Invalid JSON body.');
  }
}

export default {
  async fetch(request, env) {
    const json = (body, status = 200) =>
      Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
    const url = new URL(request.url);
    try {
      if (url.pathname === '/health' && request.method === 'GET') {
        const configured = Boolean(env.FIREBASE_PROJECT_ID && env.FIRESTORE_SERVICE_ACCOUNT);
        if (!configured) return json({ status: 'unconfigured' }, 503);
        const ready = await checkFirestore(env);
        return json({ status: ready ? 'ok' : 'unavailable' }, ready ? 200 : 503);
      }
      const results = url.pathname === '/v1/results' && request.method === 'POST';
      const ranks = url.pathname === '/v1/rankings' && request.method === 'GET';
      const progress = url.pathname === '/v1/progress' && request.method === 'POST';
      if (!results && !ranks && !progress) return json({ error: 'Route not found.' }, 404);
      const user = await authenticate(request, env.FIREBASE_PROJECT_ID);
      const body = results || progress ? await readBody(request) : null;
      const db = firestore(env, await accessToken(env));
      if (results) return json(await submit(db, user, body));
      if (progress) return json(await syncProgress(db, user, body));
      return json(await rankings(db, user, url.searchParams.get('period')));
    } catch (error) {
      if (error instanceof ApiError) return json({ error: error.message }, error.status);
      return json({ error: 'SkillVerse data is temporarily unavailable.' }, 503);
    }
  },
};
