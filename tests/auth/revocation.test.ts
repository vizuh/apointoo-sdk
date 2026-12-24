import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  AuthService,
  memoryRefreshTokenStore,
  memoryUsersStore,
  type RefreshToken,
  refreshTokenIssuedAt,
  type RefreshTokenStore,
  revokedByWatermark,
  type UsersStore,
} from '../../src/auth/index.js'

const T0 = new Date('2026-01-15T12:00:00.000Z').getTime()
const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60

describe('revokedByWatermark', () => {
  const watermark = new Date(T0)

  it('is false when there is no watermark, whatever the issue time', () => {
    expect(revokedByWatermark(new Date(T0), undefined)).toBe(false)
    expect(revokedByWatermark(undefined, undefined)).toBe(false)
    expect(revokedByWatermark(new Date(Number.NaN), undefined)).toBe(false)
  })

  it('is true for an issue time before the watermark', () => {
    expect(revokedByWatermark(new Date(T0 - 1), watermark)).toBe(true)
  })

  it('counts a tie as revoked', () => {
    expect(revokedByWatermark(new Date(T0), watermark)).toBe(true)
  })

  it('is false for an issue time after the watermark', () => {
    expect(revokedByWatermark(new Date(T0 + 1), watermark)).toBe(false)
  })

  it('fails closed on an unknown or invalid issue time once a watermark exists', () => {
    expect(revokedByWatermark(undefined, watermark)).toBe(true)
    expect(revokedByWatermark(new Date(Number.NaN), watermark)).toBe(true)
  })
})

describe('refreshTokenIssuedAt', () => {
  it('prefers createdAt', () => {
    const createdAt = new Date(T0)
    expect(refreshTokenIssuedAt({ createdAt, expiresAt: new Date(T0 + 5000) }, 60)).toBe(createdAt)
  })

  it('falls back to expiresAt minus the refresh lifetime', () => {
    const issuedAt = refreshTokenIssuedAt({ expiresAt: new Date(T0 + 60_000) }, 60)
    expect(issuedAt.getTime()).toBe(T0)
  })
})

/**
 * The memory users store has no watermark write (consumers stamp it through
 * their own store), so the tests layer one over `findById`.
 */
function makeService(opts: { legacyRows?: boolean } = {}) {
  const baseUsers = memoryUsersStore()
  const watermarks = new Map<string, Date>()
  const users: UsersStore = {
    ...baseUsers,
    async findById(id) {
      const user = await baseUsers.findById(id)
      const sessionsRevokedAt = watermarks.get(id)
      return user && sessionsRevokedAt ? { ...user, sessionsRevokedAt } : user
    },
  }
  const baseTokens = memoryRefreshTokenStore()
  const rows: RefreshToken[] = []
  const refreshTokens: RefreshTokenStore = {
    ...baseTokens,
    async insert(input) {
      if (opts.legacyRows) {
        // A store that predates `createdAt` and does not persist it.
        const legacy = { ...input }
        delete legacy.createdAt
        input = legacy
      }
      const row = await baseTokens.insert(input)
      rows.push(row)
      return row
    },
  }
  const svc = new AuthService({
    jwtSecret: randomBytes(32),
    refreshTtlSeconds: REFRESH_TTL_SECONDS,
    users,
    refreshTokens,
  })
  async function login() {
    await svc.provisionFirstAdmin({
      email: 'a@b.c',
      password: 'good-password',
    })
    const pair = await svc.login('a@b.c', 'good-password')
    const { sub } = await svc.verifyAccess(pair.accessToken)
    return { pair, userId: sub }
  }
  return { svc, watermarks, rows, refreshTokens, login }
}

describe('AuthService.refresh with a session revocation watermark', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: T0, toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stamps createdAt on every minted row and the memory store preserves it', async () => {
    const { svc, rows, login } = makeService()
    const { pair } = await login()
    vi.setSystemTime(T0 + 5000)
    await svc.refresh(pair.refreshToken)
    expect(rows.map((row) => row.createdAt?.getTime())).toEqual([T0, T0 + 5000])
  })

  it('refuses a row minted before the watermark and revokes the family', async () => {
    const { svc, watermarks, rows, refreshTokens, login } = makeService()
    const { pair, userId } = await login()
    watermarks.set(userId, new Date(T0 + 1000))
    vi.setSystemTime(T0 + 2000)

    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({
      name: 'AuthError',
      code: 'SESSION_REVOKED',
    })
    // Nothing was minted, and the family is dead: a retry is plain reuse.
    expect(rows).toHaveLength(1)
    expect(await refreshTokens.hasActiveInFamily(rows[0]!.family)).toBe(false)
    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
  })

  it('refuses on the grace path too, and takes the live successor down with it', async () => {
    const { svc, watermarks, rows, refreshTokens, login } = makeService()
    const { pair, userId } = await login()
    vi.setSystemTime(T0 + 1000)
    const rotated = await svc.refresh(pair.refreshToken)
    // The watermark lands after the first row was minted. Presenting that
    // already-rotated row inside the grace window would otherwise mint a
    // sibling, because the family still has a live successor.
    watermarks.set(userId, new Date(T0 + 500))
    vi.setSystemTime(T0 + 2000)

    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({
      code: 'SESSION_REVOKED',
    })
    expect(rows).toHaveLength(2)
    expect(await refreshTokens.hasActiveInFamily(rows[0]!.family)).toBe(false)
    await expect(svc.refresh(rotated.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
  })

  it('allows a row minted after the watermark', async () => {
    const { svc, watermarks, login } = makeService()
    const { pair, userId } = await login()
    watermarks.set(userId, new Date(T0 - 1))
    vi.setSystemTime(T0 + 2000)

    const rotated = await svc.refresh(pair.refreshToken)
    expect(rotated.refreshToken).not.toBe(pair.refreshToken)
    // The rotated row is newer still, so the session keeps rotating.
    vi.setSystemTime(T0 + 4000)
    await expect(svc.refresh(rotated.refreshToken)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
  })

  it('refuses a row minted in the same instant as the watermark (tie)', async () => {
    const { svc, watermarks, login } = makeService()
    const { pair, userId } = await login()
    watermarks.set(userId, new Date(T0))
    vi.setSystemTime(T0 + 2000)

    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({
      code: 'SESSION_REVOKED',
    })
  })

  it('legacy row without createdAt uses expiresAt minus the refresh lifetime', async () => {
    const refused = makeService({ legacyRows: true })
    const a = await refused.login()
    expect(refused.rows[0]!.createdAt).toBeUndefined()
    // Fallback mint time is exactly T0, so a watermark at T0 is a tie.
    refused.watermarks.set(a.userId, new Date(T0))
    vi.setSystemTime(T0 + 2000)
    await expect(refused.svc.refresh(a.pair.refreshToken)).rejects.toMatchObject({
      code: 'SESSION_REVOKED',
    })

    vi.setSystemTime(T0)
    const allowed = makeService({ legacyRows: true })
    const b = await allowed.login()
    allowed.watermarks.set(b.userId, new Date(T0 - 1))
    vi.setSystemTime(T0 + 2000)
    const rotated = await allowed.svc.refresh(b.pair.refreshToken)
    expect(rotated.refreshToken).not.toBe(b.pair.refreshToken)
  })

  it('leaves a user without a watermark unaffected', async () => {
    const { svc, rows, login } = makeService()
    const { pair } = await login()
    vi.setSystemTime(T0 + 1000)
    const second = await svc.refresh(pair.refreshToken)
    vi.setSystemTime(T0 + 2000)
    const third = await svc.refresh(second.refreshToken)
    expect(third.refreshToken).not.toBe(second.refreshToken)
    expect(rows).toHaveLength(3)
  })
})
