import { randomBytes } from 'node:crypto'
import { SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'

import {
  AuthService,
  hashPassword,
  issueAccessToken,
  memoryRefreshTokenStore,
  memoryUsersStore,
  verifyAccessToken,
} from '../../src/auth/index.js'

const PASSWORD = 'pw_correct_horse_battery'

function makeService() {
  const users = memoryUsersStore()
  const svc = new AuthService({
    jwtSecret: randomBytes(32),
    users,
    refreshTokens: memoryRefreshTokenStore(),
  })
  return { svc, users }
}

function decodePayload(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>
}

describe('mfaEnrolled access claim', () => {
  it('is absent by default, both in the token and in the verified claims', async () => {
    const secret = randomBytes(32)
    const token = await issueAccessToken({ sub: 'usr_op', tids: ['tenant-x'], role: 'operator' }, secret)
    expect('mfaEnrolled' in decodePayload(token)).toBe(false)
    const claims = await verifyAccessToken(token, secret)
    expect('mfaEnrolled' in claims).toBe(false)
    expect(claims).toEqual({ sub: 'usr_op', tids: ['tenant-x'], role: 'operator' })
  })

  it.each([true, false])('round trips mfaEnrolled=%s', async (mfaEnrolled) => {
    const secret = randomBytes(32)
    const token = await issueAccessToken({ sub: 'usr_op', tids: ['tenant-x'], role: 'operator', mfaEnrolled }, secret)
    expect(decodePayload(token).mfaEnrolled).toBe(mfaEnrolled)
    const claims = await verifyAccessToken(token, secret)
    expect(claims.mfaEnrolled).toBe(mfaEnrolled)
  })

  it.each(['true', 1, null, {}])('rejects non-boolean mfaEnrolled (%j) with INVALID_TOKEN', async (value) => {
    const secret = randomBytes(32)
    const token = await new SignJWT({ tids: ['tenant-x'], role: 'operator', mfaEnrolled: value })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('apointoo')
      .setSubject('usr_x')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(secret)
    await expect(verifyAccessToken(token, secret)).rejects.toMatchObject({
      name: 'AuthError',
      code: 'INVALID_TOKEN',
    })
  })

  it('login for a user without mfaEnrolled mints a token without the claim', async () => {
    const { svc } = makeService()
    await svc.provisionFirstAdmin({ email: 'a@b.c', password: PASSWORD })
    const pair = await svc.login('a@b.c', PASSWORD)
    expect('mfaEnrolled' in decodePayload(pair.accessToken)).toBe(false)
    expect('mfaEnrolled' in (await svc.verifyAccess(pair.accessToken))).toBe(false)
  })

  it.each([true, false])('login for a user with mfaEnrolled=%s carries it, and so does refresh', async (mfaEnrolled) => {
    const { svc, users } = makeService()
    await users.insert({
      email: 'op@example.com',
      passwordHash: await hashPassword(PASSWORD),
      authorizedTenants: ['tenant-x'],
      role: 'operator',
      mfaEnrolled,
    })
    const pair = await svc.login('op@example.com', PASSWORD)
    expect((await svc.verifyAccess(pair.accessToken)).mfaEnrolled).toBe(mfaEnrolled)
    const rotated = await svc.refresh(pair.refreshToken)
    expect((await svc.verifyAccess(rotated.accessToken)).mfaEnrolled).toBe(mfaEnrolled)
  })
})
