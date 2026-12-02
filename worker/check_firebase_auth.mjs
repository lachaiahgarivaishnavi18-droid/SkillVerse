import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host ?? '')) {
  throw new Error('Run this check with the local Firebase Authentication emulator.');
}
const origin = 'http://' + host;
const project = 'demo-skillverse';
const email = 'local-' + randomBytes(6).toString('hex') + '@example.invalid';
const password = randomBytes(18).toString('base64url');
async function call(method, data) {
  const response = await fetch(origin + '/identitytoolkit.googleapis.com/v1/accounts:' + method + '?key=emulator', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  assert.equal(response.status, 200, result.error?.message);
  return result;
}
const signup = await call('signUp', { email, password, returnSecureToken: true });
const codes = await fetch(origin + '/emulator/v1/projects/' + project + '/oobCodes');
assert.equal(codes.status, 200);
assert.equal((await codes.json()).oobCodes.some(entry => entry.email === email), false);
const session = await call('signInWithPassword', { email, password, returnSecureToken: true });
assert.equal(session.localId, signup.localId);
const claims = JSON.parse(Buffer.from(session.idToken.split('.')[1], 'base64url'));
assert.equal(claims.email_verified, false);
console.log('Local Firebase signup and password sign-in passed for an unverified account.');
