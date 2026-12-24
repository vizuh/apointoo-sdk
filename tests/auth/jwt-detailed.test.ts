import { randomBytes } from 'node:crypto'
import { SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'

import {
  type AccessClaims,
  ACCESS_TOKEN_TTL_SECONDS,
  AuthService,
  issueAccessToken,
  memoryRefreshTokenStore,
  memoryUsersStore,
  verifyAccessToken,
  verifyAccessTokenDetailed,
} from '../../src/auth/index.js'

const CLAIMS: AccessClaims = {
  sub: 'usr_op',
  tids: ['tenant-x'],
  role: 'operator',
}

async function errorCode(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (err: unknown) {
    expect((err as { name?: string }).name).toBe('AuthError')
    return (err as { code?: unknown }).code
  }
  throw new Error('expected the promise to reject')
}

describe('verifyAccessTokenDetailed', () => {
  it('returns the claims plus issuedAt and expiresAt matching issuance', async () => {
    const secret = randomBytes(32)
    const before = Date.now()
    const token = await issueAccessToken(CLAIMS, secret)
    const after = Date.now()
    const result = await verifyAccessTokenDetailed(token, secret)

    expect(result.claims).toEqual(CLAIMS)
    expect(result.issuedAt).toBeInstanceOf(Date)
    expect(result.expiresAt).toBeInstanceOf(Date)
    const issuedAt = result.issuedAt!.getTime()
    const expiresAt = result.expiresAt!.getTime()
    // `iat` is truncated to whole seconds, so it can sit up to a second before issuance.
    expect(issuedAt).toBeGreaterThan(before - 1000)
    expect(issuedAt).toBeLessThanOrEqual(after)
    expect(expiresAt - issuedAt).toBe(ACCESS_TOKEN_TTL_SECONDS * 1000)
  })

  it('expiresAt minus issuedAt equals a custom TTL', async () => {
    const secret = randomBytes(32)
    const token = await issueAccessToken(CLAIMS, secret, 30 * 60)
    const { issuedAt, expiresAt } = await verifyAccessTokenDetailed(token, secret)
    expect(expiresAt!.getTime() - issuedAt!.getTime()).toBe(30 * 60 * 1000)
  })

  it('leaves verifyAccessToken output unchanged', async () => {
    const secret = randomBytes(32)
    const token = await issueAccessToken(CLAIMS, secret)
    const claims = await verifyAccessToken(token, secret)
    expect(claims).toEqual(CLAIMS)
    expect(Object.keys(claims).sort()).toEqual(['role', 'sub', 'tids'])
    expect((await verifyAccessTokenDetailed(token, secret)).claims).toEqual(claims)
  })

  it('rejects an expired token with the same code as verifyAccessToken', async () => {
    const secret = randomBytes(32)
    const now = Math.floor(Date.now() / 1000)
    const token = await new SignJWT({ tids: CLAIMS.tids, role: CLAIMS.role })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('apointoo')
      .setSubject(CLAIMS.sub)
      .setIssuedAt(now - 600)
      .setExpirationTime(now - 300)
      .sign(secret)
    const detailed = await errorCode(verifyAccessTokenDetailed(token, secret))
    expect(detailed).toBe('EXPIRED_TOKEN')
    expect(detailed).toBe(await errorCode(verifyAccessToken(token, secret)))
  })

  it('rejects invalid tokens with the same code as verifyAccessToken', async () => {
    const secret = randomBytes(32)
    const wrongSecret = await issueAccessToken(CLAIMS, randomBytes(32))
    const missingSub = await new SignJWT({
      tids: CLAIMS.tids,
      role: CLAIMS.role,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('apointoo')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(secret)
    for (const token of ['not.a.jwt', wrongSecret, missingSub]) {
      const detailed = await errorCode(verifyAccessTokenDetailed(token, secret))
      expect(detailed).toBe('INVALID_TOKEN')
      expect(detailed).toBe(await errorCode(verifyAccessToken(token, secret)))
    }
  })

  it('returns undefined bounds when the token carries no iat or exp', async () => {
    const secret = randomBytes(32)
    const token = await new SignJWT({ tids: CLAIMS.tids, role: CLAIMS.role })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('apointoo')
      .setSubject(CLAIMS.sub)
      .sign(secret)
    const result = await verifyAccessTokenDetailed(token, secret)
    expect(result).toEqual({
      claims: CLAIMS,
      issuedAt: undefined,
      expiresAt: undefined,
    })
    expect(await verifyAccessToken(token, secret)).toEqual(CLAIMS)
  })
})

describe('AuthService.verifyAccessDetailed', () => {
  it('reports the configured access TTL and the same claims as verifyAccess', async () => {
    const svc = new AuthService({
      jwtSecret: randomBytes(32),
      accessTtlSeconds: 30 * 60,
      users: memoryUsersStore(),
      refreshTokens: memoryRefreshTokenStore(),
    })
    await svc.provisionFirstAdmin({
      email: 'a@b.c',
      password: 'good-password',
    })
    const before = Date.now()
    const pair = await svc.login('a@b.c', 'good-password')
    const result = await svc.verifyAccessDetailed(pair.accessToken)

    expect(result.claims).toEqual(await svc.verifyAccess(pair.accessToken))
    expect(result.expiresAt!.getTime() - result.issuedAt!.getTime()).toBe(30 * 60 * 1000)
    expect(result.issuedAt!.getTime()).toBeGreaterThan(before - 1000)
    expect(Math.abs(result.expiresAt!.getTime() - pair.accessExpiresAt.getTime())).toBeLessThan(
      1000,
    )
  })

  it('rejects a malformed token with INVALID_TOKEN', async () => {
    const svc = new AuthService({
      jwtSecret: randomBytes(32),
      users: memoryUsersStore(),
      refreshTokens: memoryRefreshTokenStore(),
    })
    await expect(svc.verifyAccessDetailed('not.a.jwt')).rejects.toMatchObject({
      name: 'AuthError',
      code: 'INVALID_TOKEN',
    })
  })
})
