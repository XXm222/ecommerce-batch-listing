const test = require('node:test');
const assert = require('node:assert/strict');
const { SmsLoginAttempts } = require('../dist-electron/electron/sms-login-attempt.js');

test('SMS attempt is scoped to one shop, expires, and can only be consumed once', () => {
  const attempts = new SmsLoginAttempts();
  attempts.issue('shop-a', 'attempt-a', 1_000, 500);
  assert.equal(attempts.isValid('shop-a', 'attempt-a', 1_499), true);
  assert.equal(attempts.isValid('shop-b', 'attempt-a', 1_100), false);
  assert.equal(attempts.isValid('shop-a', 'wrong', 1_100), false);
  assert.equal(attempts.isValid('shop-a', 'attempt-a', 1_501), false);
  assert.equal(attempts.consume('shop-a', 'wrong', 1_100), false);
  assert.equal(attempts.consume('shop-b', 'attempt-a', 1_100), false);
  assert.equal(attempts.consume('shop-a', 'attempt-a', 1_499), true);
  assert.equal(attempts.consume('shop-a', 'attempt-a', 1_499), false);
});

test('issuing a new SMS attempt invalidates old proof and clear removes it', () => {
  const attempts = new SmsLoginAttempts();
  attempts.issue('shop-a', 'old', 10, 1_000);
  attempts.issue('shop-a', 'new', 20, 1_000);
  assert.equal(attempts.consume('shop-a', 'old', 21), false);
  assert.equal(attempts.isValid('shop-a', 'new', 21), true);
  attempts.clear();
  assert.equal(attempts.isValid('shop-a', 'new', 21), false);
});

test('attempt is bound to the shop account and login mode, so switching accounts invalidates it', () => {
  const attempts = new SmsLoginAttempts();
  attempts.issue('shop-a', 'once', 1_000, 60_000, '13800000000', 'sms');
  assert.equal(attempts.isValid('shop-a', 'once', 1_100, '13800000000', 'sms'), true);
  assert.equal(attempts.isValid('shop-a', 'once', 1_100, '13900000000', 'sms'), false);
  assert.equal(attempts.isValid('shop-a', 'once', 1_100, '13800000000', 'password'), false);
  assert.equal(attempts.consume('shop-a', 'once', 1_100, '13900000000', 'sms'), false);
  assert.equal(attempts.consume('shop-a', 'once', 1_100, '13800000000', 'sms'), true);
});
