import { randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Wrap the argon2 binding so the tests can count verify calls and make one fail,
// while every call still runs the real implementation by default.
vi.mock('@node-rs/argon2', async (importOriginal) => {
  const actual = await importOriginal<typeof Argon2>()
  return { ...actual, hash: vi.fn(actual.hash), verify: vi.fn(actual.verify) }
})

import type * as Argon2 from '@node-rs/argon2'
import { hash, verify } from '@node-rs/argon2'

import { AuthService, memoryRefreshTokenStore, memoryUsersStore } from '../../src/auth/index.js'

const EMAIL = 'a@b.c'
const PASSWORD = 'good-password'

async function makeService() {
  const svc = new AuthService({
    jwtSecret: randomBytes(32),
    users: memoryUsersStore(),
    refreshTokens: memoryRefreshTokenStore(),
  })
  await svc.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
  return svc
}

async function loginError(svc: AuthService, email: string, password: string) {
  const err: unknown = await svc.login(email, password).then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(Error)
  const { name, code, message } = err as Error & { code?: string }
  return { name, code, message }
}

const INVALID = {
  name: 'AuthError',
  code: 'INVALID_CREDENTIALS',
  message: 'invalid email or password',
}

describe('AuthService.login with an unknown email', () => {
  beforeEach(() => {
    vi.mocked(hash).mockClear()
    vi.mocked(verify).mockClear()
  })

  it('performs exactly one verify, the same as a wrong password', async () => {
    const svc = await makeService()

    vi.mocked(verify).mockClear()
    const wrongPassword = await loginError(svc, EMAIL, 'wrong-password')
    expect(verify).toHaveBeenCalledTimes(1)

    vi.mocked(verify).mockClear()
    const unknownEmail = await loginError(svc, 'ghost@example.com', 'wrong-password')
    expect(verify).toHaveBeenCalledTimes(1)

    expect(wrongPassword).toEqual(INVALID)
    expect(unknownEmail).toEqual(wrongPassword)
  })

  it('verifies the submitted password against an argon2id hash that is computed once', async () => {
    const svc = await makeService()
    await loginError(svc, 'ghost@example.com', 'first-attempt')
    vi.mocked(hash).mockClear()
    vi.mocked(verify).mockClear()

    await loginError(svc, 'ghost@example.com', 'second-attempt')
    await loginError(svc, 'other@example.com', 'third-attempt')

    expect(hash).not.toHaveBeenCalled()
    expect(verify).toHaveBeenCalledTimes(2)
    const [firstHash, firstPlain] = vi.mocked(verify).mock.calls[0]!
    const [secondHash, secondPlain] = vi.mocked(verify).mock.calls[1]!
    expect(firstHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/)
    expect(secondHash).toBe(firstHash)
    expect(firstPlain).toBe('second-attempt')
    expect(secondPlain).toBe('third-attempt')
  })

  it('throws the same error when the dummy verify fails', async () => {
    const svc = await makeService()
    vi.mocked(verify).mockRejectedValueOnce(new Error('argon2 unavailable'))

    expect(await loginError(svc, 'ghost@example.com', 'wrong-password')).toEqual(INVALID)
    expect(verify).toHaveBeenCalledTimes(1)
  })

  it('throws the same error when the dummy hash cannot be computed, and retries it later', async () => {
    vi.resetModules()
    const argon2 = await import('@node-rs/argon2')
    const fresh = await import('../../src/auth/index.js')
    const svc = new fresh.AuthService({
      jwtSecret: randomBytes(32),
      users: fresh.memoryUsersStore(),
      refreshTokens: fresh.memoryRefreshTokenStore(),
    })
    vi.mocked(argon2.hash).mockClear()
    vi.mocked(argon2.verify).mockClear()
    vi.mocked(argon2.hash).mockRejectedValueOnce(new Error('out of memory'))

    await expect(svc.login('ghost@example.com', 'wrong-password')).rejects.toMatchObject(INVALID)
    expect(argon2.verify).not.toHaveBeenCalled()

    await expect(svc.login('ghost@example.com', 'wrong-password')).rejects.toMatchObject(INVALID)
    expect(argon2.hash).toHaveBeenCalledTimes(2)
    expect(argon2.verify).toHaveBeenCalledTimes(1)
  })

  it('still lets the right password in for a known email, with one verify', async () => {
    const svc = await makeService()
    vi.mocked(verify).mockClear()
    const pair = await svc.login(EMAIL, PASSWORD)
    expect(pair.accessToken).toMatch(/^eyJ/)
    expect(verify).toHaveBeenCalledTimes(1)
  })
})
