import { randomBytes } from 'node:crypto'
import { SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'

import { issueAccessToken, verifyAccessToken } from '../../src/auth/index.js'

async function signRaw(payload: Record<string, unknown>, secret: Uint8Array): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('apointoo')
    .setSubject('usr_x')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(secret)
}

describe('verifyAccessToken tids claim', () => {
  it('round-trips a token issued with an empty tids array', async () => {
    const secret = randomBytes(32)
    const token = await issueAccessToken({ sub: 'usr_new', tids: [], role: 'operator' }, secret)
    await expect(verifyAccessToken(token, secret)).resolves.toEqual({
      sub: 'usr_new',
      tids: [],
      role: 'operator',
    })
  })

  it('still round-trips a token with tenant scope', async () => {
    const secret = randomBytes(32)
    const token = await issueAccessToken({ sub: 'usr_op', tids: ['tenant-x', 'tenant-y'], role: 'operator' }, secret)
    const claims = await verifyAccessToken(token, secret)
    expect(claims.tids).toEqual(['tenant-x', 'tenant-y'])
  })

  it('rejects a token with no tids claim', async () => {
    const secret = randomBytes(32)
    const token = await signRaw({ role: 'operator' }, secret)
    await expect(verifyAccessToken(token, secret)).rejects.toMatchObject({ code: 'INVALID_TOKEN' })
  })

  it.each([
    ['a string', 'tenant-x'],
    ['null', null],
    ['an object', { 0: 'tenant-x' }],
    ['a number', 1],
  ])('rejects a token whose tids is %s', async (_label, tids) => {
    const secret = randomBytes(32)
    const token = await signRaw({ tids, role: 'operator' }, secret)
    await expect(verifyAccessToken(token, secret)).rejects.toMatchObject({ code: 'INVALID_TOKEN' })
  })

  it.each([
    ['string and number', ['tenant-x', 1]],
    ['string and null', ['tenant-x', null]],
    ['nested array', [['tenant-x']]],
  ])('rejects a token whose tids array mixes types (%s)', async (_label, tids) => {
    const secret = randomBytes(32)
    const token = await signRaw({ tids, role: 'operator' }, secret)
    await expect(verifyAccessToken(token, secret)).rejects.toMatchObject({ code: 'INVALID_TOKEN' })
  })
})
