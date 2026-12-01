import assert from 'node:assert/strict';
import test from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import { assertActiveActor, getJwtSecret, isJwtActor, requireCredentials } from '../src/security';

test('active account tokens must match the current database role', () => {
  const actor = { sub: 'student-1', role: 'STUDENT' as const };
  assert.deepEqual(assertActiveActor(actor, { active: true, role: 'STUDENT' }), actor);
  assert.throws(() => assertActiveActor(actor, { active: false, role: 'STUDENT' }), UnauthorizedException);
  assert.throws(() => assertActiveActor(actor, { active: true, role: 'ADMIN' }), UnauthorizedException);
  assert.throws(() => assertActiveActor(actor, null), UnauthorizedException);
});

test('JWT actor claims require a valid subject and role', () => {
  assert.equal(isJwtActor({ sub: 'user-1', role: 'FACULTY' }), true);
  assert.equal(isJwtActor({ sub: 1, role: 'FACULTY' }), false);
  assert.equal(isJwtActor({ sub: 'user-1', role: 'OWNER' }), false);
});

test('login credentials are normalized and malformed bodies are rejected', () => {
  assert.deepEqual(requireCredentials({ email: ' Admin@Tezu.Ac.In ', password: 'secret' }), {
    email: 'admin@tezu.ac.in',
    password: 'secret',
  });
  for (const body of [undefined, null, {}, { email: 'a@b.c' }, { email: 42, password: 'secret' }]) {
    assert.throws(() => requireCredentials(body), UnauthorizedException);
  }
});

test('production requires a nontrivial configured JWT secret', () => {
  const oldSecret = process.env.JWT_SECRET;
  const oldEnvironment = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'short';
    assert.throws(() => getJwtSecret(), /at least 32 characters/);
    process.env.JWT_SECRET = 'q'.repeat(32);
    assert.equal(getJwtSecret(), 'q'.repeat(32));
  } finally {
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
    if (oldEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldEnvironment;
  }
});
