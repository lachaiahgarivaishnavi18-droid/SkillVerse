import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import worker, { grade } from './index.mjs';
import catalog from './catalog.json' with { type: 'json' };

const [question, answer] = Object.entries(catalog.quiz)[0];

test('grading checks trusted keys and preserves completion-only interview credit', () => {
  assert.deepEqual(grade('quiz', { [question]: answer, unknown: answer }), [question]);
  assert.deepEqual(grade('quiz', { [question]: answer + 1 }), []);
  assert.throws(() => grade('toString', { [question]: answer }), /Invalid quiz submission/);
  assert.throws(() => grade('quiz', { [question]: '1' }), /Invalid quiz answers/);
  const interview = Object.keys(catalog.mock_interview)[0];
  assert.deepEqual(grade('mock_interview', { [interview]: true }), [interview]);
  assert.deepEqual(grade('mock_interview', { [interview]: false }), []);
});

test('session signature is enforced and only newly credited answers increment rankings', async t => {
  const project = 'worker-test';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' };
  const env = {
    FIREBASE_PROJECT_ID: project,
    FIRESTORE_SERVICE_ACCOUNT: JSON.stringify({
      project_id: project,
      client_email: 'worker@example.invalid',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    }),
  };
  const base = 'projects/' + project + '/databases/(default)/documents/';
  const docs = new Map();
  let writeQueue = Promise.resolve();
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.hostname === 'www.googleapis.com') return Response.json({ keys: [jwk] });
    if (url.hostname === 'oauth2.googleapis.com') {
      return Response.json({ access_token: 'fake-google-oauth', expires_in: 3600 });
    }
    assert.equal(url.hostname, 'firestore.googleapis.com');
    assert.equal(options.headers.Authorization, 'Bearer fake-google-oauth');
    const request = options.body ? JSON.parse(options.body) : null;
    if (url.pathname.endsWith(':batchGet')) {
      return Response.json(request.documents.map(name =>
        docs.has(name) ? { found: docs.get(name) } : { missing: name }));
    }
    if (url.pathname.endsWith(':commit')) {
      const result = writeQueue.then(() => {
        if (request.writes.some(write => write.currentDocument?.exists === false &&
            docs.has(write.update.name))) {
          return Response.json({ error: { status: 'ALREADY_EXISTS' } }, { status: 409 });
        }
        for (const { update, updateTransforms } of request.writes) {
          const fields = { ...docs.get(update.name)?.fields, ...update.fields };
          for (const transform of updateTransforms ?? []) {
            fields.points = { integerValue: String(Number(fields.points?.integerValue ?? 0) +
              Number(transform.increment.integerValue)) };
          }
          docs.set(update.name, { name: update.name, fields });
        }
        return Response.json({});
      });
      writeQueue = result;
      return result;
    }
    if (url.pathname.endsWith(':runQuery')) {
      return Response.json([...docs.values()]
        .filter(doc => doc.name.startsWith(base + 'leaderboards/global/scores/'))
        .map(document => ({ document })));
    }
    const document = docs.get(decodeURI(url.pathname.slice('/v1/'.length)));
    return document ? Response.json(document) : Response.json({}, { status: 404 });
  });

  const now = Math.floor(Date.now() / 1000);
  const base64 = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const signed = base64({ alg: 'RS256', kid: 'test' }) + '.' + base64({
    aud: project, iss: 'https://securetoken.google.com/' + project,
    sub: 'learner', email_verified: false, name: 'Test learner',
    iat: now, auth_time: now, exp: now + 3600,
  });
  const token = signed + '.' + sign('sha256', Buffer.from(signed), privateKey).toString('base64url');
  const send = (path, bearer, body) => worker.fetch(new Request('https://worker.invalid' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + bearer },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), env);

  assert.equal((await send('/v1/rankings?period=global', signed + '.AAAA')).status, 401);
  assert.deepEqual(await (await send('/v1/rankings?period=global', token)).json(), []);
  const submit = { source: 'quiz', answers: { [question]: answer }, points: 999999 };
  const concurrent = await Promise.all([
    send('/v1/results', token, submit),
    send('/v1/results', token, submit),
  ]);
  const awards = await Promise.all(concurrent.map(async response => {
    assert.equal(response.status, 200);
    return (await response.json()).awarded;
  }));
  assert.deepEqual(awards.sort(), [0, 1]);
  const alternate = { ...submit, answers: { ...submit.answers, unknown: 0 } };
  assert.deepEqual(await (await send('/v1/results', token, alternate)).json(), { awarded: 0 });
  assert.deepEqual(await (await send('/v1/rankings?period=global', token)).json(), [
    { full_name: 'Test learner', points: 1, rank: 1, is_you: true },
  ]);
});
