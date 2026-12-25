import { randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import {
  AuthError,
  AuthService,
  memoryRefreshTokenStore,
  memoryUsersStore,
  type RefreshTokenStore,
} from '../../src/auth/index.js'

const OLD_PASSWORD = 'old-password-123'
const NEW_PASSWORD = 'new-password-456'

function makeService(refreshTokens: RefreshTokenStore = memoryRefreshTokenStore()) {
  const users = memoryUsersStore()
  const svc = new AuthService({
    jwtSecret: randomBytes(32),
    users,
    refreshTokens,
  })
  return { svc, users, refreshTokens }
}

// Simulates a downstream store written before revokeAllForUser existed.
function legacyRefreshTokenStore(): RefreshTokenStore {
  const store = memoryRefreshTokenStore()
  delete store.revokeAllForUser
  return store
}

async function seedUser(svc: AuthService, email = 'a@b.c') {
  return svc.signup({ email, password: OLD_PASSWORD, tenantId: 'tenant-x' })
}

describe('memoryRefreshTokenStore.revokeAllForUser', () => {
  it('revokes only the given user, counts what it revoked, and is idempotent', async () => {
    const { svc, refreshTokens } = makeService()
    const alice = await seedUser(svc, 'alice@example.com')
    await seedUser(svc, 'bob@example.com')
    const a1 = await svc.login('alice@example.com', OLD_PASSWORD)
    const a2 = await svc.login('alice@example.com', OLD_PASSWORD)
    // Rotation leaves one already-revoked token behind: it must not be counted.
    const a2b = await svc.refresh(a2.refreshToken)
    const bob = await svc.login('bob@example.com', OLD_PASSWORD)

    expect(await refreshTokens.revokeAllForUser?.(alice.id)).toBe(2)
    expect(await refreshTokens.revokeAllForUser?.(alice.id)).toBe(0)
    expect(await refreshTokens.revokeAllForUser?.('usr_unknown')).toBe(0)

    await expect(svc.refresh(a1.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
    await expect(svc.refresh(a2b.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
    await expect(svc.refresh(bob.refreshToken)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
  })
})

describe('AuthService.revokeAllSessions', () => {
  it('revokes every session of the user and returns the count', async () => {
    const { svc } = makeService()
    const user = await seedUser(svc)
    const first = await svc.login('a@b.c', OLD_PASSWORD)
    const second = await svc.login('a@b.c', OLD_PASSWORD)

    await expect(svc.revokeAllSessions(user.id)).resolves.toBe(2)

    await expect(svc.refresh(first.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
    await expect(svc.refresh(second.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
  })

  it('returns 0 for a user with no sessions', async () => {
    const { svc } = makeService()
    const user = await seedUser(svc)
    await expect(svc.revokeAllSessions(user.id)).resolves.toBe(0)
  })

  it('a rotated token inside the reuse grace window cannot resurrect a revoked user', async () => {
    const { svc } = makeService()
    const user = await seedUser(svc)
    const first = await svc.login('a@b.c', OLD_PASSWORD)
    await svc.refresh(first.refreshToken)

    await svc.revokeAllSessions(user.id)

    await expect(svc.refresh(first.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
  })

  it('throws a plain Error, not an AuthError, when the store lacks revokeAllForUser', async () => {
    const { svc } = makeService(legacyRefreshTokenStore())
    const user = await seedUser(svc)
    const pair = await svc.login('a@b.c', OLD_PASSWORD)

    const err = await svc.revokeAllSessions(user.id).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(AuthError)
    expect((err as Error).message).toMatch(/revokeAllForUser/)

    // Nothing was revoked, which is exactly why this must not resolve quietly.
    await expect(svc.refresh(pair.refreshToken)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
  })
})

describe('AuthService.changePassword', () => {
  it('changes the password and signs out every session', async () => {
    const { svc } = makeService()
    const user = await seedUser(svc)
    const first = await svc.login('a@b.c', OLD_PASSWORD)
    const second = await svc.login('a@b.c', OLD_PASSWORD)

    await expect(
      svc.changePassword({
        userId: user.id,
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
    ).resolves.toEqual({ sessionsRevoked: 2 })

    await expect(svc.login('a@b.c', OLD_PASSWORD)).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    })
    await expect(svc.refresh(first.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
    await expect(svc.refresh(second.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
    // The route layer signs the caller back in with the new password.
    await expect(svc.login('a@b.c', NEW_PASSWORD)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
  })

  it('leaves other users untouched', async () => {
    const { svc } = makeService()
    const alice = await seedUser(svc, 'alice@example.com')
    await seedUser(svc, 'bob@example.com')
    const bob = await svc.login('bob@example.com', OLD_PASSWORD)

    await svc.changePassword({
      userId: alice.id,
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
    })

    await expect(svc.refresh(bob.refreshToken)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
    await expect(svc.login('bob@example.com', OLD_PASSWORD)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
  })

  it('unknown user id is USER_GONE', async () => {
    const { svc } = makeService()
    await expect(
      svc.changePassword({
        userId: 'usr_missing',
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
    ).rejects.toMatchObject({ name: 'AuthError', code: 'USER_GONE' })
  })

  it('wrong current password is INVALID_CREDENTIALS and changes nothing', async () => {
    const { svc, users } = makeService()
    const user = await seedUser(svc)
    const pair = await svc.login('a@b.c', OLD_PASSWORD)
    const updatePassword = vi.spyOn(users, 'updatePassword')

    await expect(
      svc.changePassword({
        userId: user.id,
        currentPassword: 'not-the-password',
        newPassword: NEW_PASSWORD,
      }),
    ).rejects.toMatchObject({ name: 'AuthError', code: 'INVALID_CREDENTIALS' })

    expect(updatePassword).not.toHaveBeenCalled()
    await expect(svc.login('a@b.c', OLD_PASSWORD)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
    await expect(svc.refresh(pair.refreshToken)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
  })

  it.each([
    ['too short', 'short'],
    ['too long', 'x'.repeat(1025)],
    ['not a string', 12345678 as unknown as string],
  ])('new password %s is INVALID_PASSWORD and changes nothing', async (_label, newPassword) => {
    const { svc, users } = makeService()
    const user = await seedUser(svc)
    const pair = await svc.login('a@b.c', OLD_PASSWORD)
    const updatePassword = vi.spyOn(users, 'updatePassword')

    await expect(
      svc.changePassword({
        userId: user.id,
        currentPassword: OLD_PASSWORD,
        newPassword,
      }),
    ).rejects.toMatchObject({ name: 'AuthError', code: 'INVALID_PASSWORD' })

    expect(updatePassword).not.toHaveBeenCalled()
    await expect(svc.refresh(pair.refreshToken)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
  })

  it('checks the new-password policy before touching the store', async () => {
    const { svc, users } = makeService()
    const findById = vi.spyOn(users, 'findById')

    await expect(
      svc.changePassword({
        userId: 'usr_missing',
        currentPassword: 'not-the-password',
        newPassword: 'short',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PASSWORD' })
    expect(findById).not.toHaveBeenCalled()
  })

  it('updates the password before revoking sessions', async () => {
    const { svc, users, refreshTokens } = makeService()
    const user = await seedUser(svc)
    const calls: string[] = []
    const realUpdate = users.updatePassword.bind(users)
    vi.spyOn(users, 'updatePassword').mockImplementation(async (id, hash) => {
      calls.push('updatePassword')
      await realUpdate(id, hash)
    })
    vi.spyOn(refreshTokens, 'revokeAllForUser').mockImplementation(async () => {
      calls.push('revokeAllForUser')
      return 0
    })

    await svc.changePassword({
      userId: user.id,
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
    })

    expect(calls).toEqual(['updatePassword', 'revokeAllForUser'])
  })

  it('store without revokeAllForUser: password still changes, sessionsRevoked is null', async () => {
    const { svc } = makeService(legacyRefreshTokenStore())
    const user = await seedUser(svc)
    const pair = await svc.login('a@b.c', OLD_PASSWORD)

    await expect(
      svc.changePassword({
        userId: user.id,
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
    ).resolves.toEqual({ sessionsRevoked: null })

    await expect(svc.login('a@b.c', OLD_PASSWORD)).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    })
    await expect(svc.login('a@b.c', NEW_PASSWORD)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
    // Documented gap of a legacy store: the old session is still live.
    await expect(svc.refresh(pair.refreshToken)).resolves.toMatchObject({
      refreshToken: expect.any(String),
    })
  })
})
