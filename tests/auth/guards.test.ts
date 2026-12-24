import { describe, expect, expectTypeOf, it } from 'vitest'

import {
  AUTH_ERROR_CODES,
  AuthError,
  type AuthErrorCode,
  isAuthError,
  isAuthErrorCode,
} from '../../src/auth/index.js'

/** The union as it was hand-written before it was derived from the tuple. */
type ExpectedAuthErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'INVALID_TOKEN'
  | 'EXPIRED_TOKEN'
  | 'INVALID_REFRESH'
  | 'EXPIRED_REFRESH'
  | 'REUSED_REFRESH'
  | 'USER_GONE'
  | 'EMAIL_TAKEN'
  | 'FORBIDDEN'
  | 'ACCOUNT_SUSPENDED'
  | 'BOOTSTRAP_NOT_ALLOWED'
  | 'INVALID_PASSWORD'

/**
 * Same shape as the SDK class but a distinct class identity, as happens when
 * the package is compiled into a second bundle.
 */
function makeForeignAuthError(code: string, message = 'from another bundle'): Error {
  class AuthError extends Error {
    readonly code: string
    constructor(c: string, m: string) {
      super(m)
      this.name = 'AuthError'
      this.code = c
    }
  }
  return new AuthError(code, message)
}

describe('AUTH_ERROR_CODES', () => {
  it('keeps every pre-existing member of the AuthErrorCode union', () => {
    // Later additions to the tuple are fine; removals and renames are not.
    expectTypeOf<ExpectedAuthErrorCode>().toMatchTypeOf<AuthErrorCode>()
    expectTypeOf<(typeof AUTH_ERROR_CODES)[number]>().toEqualTypeOf<AuthErrorCode>()

    const expected: ExpectedAuthErrorCode[] = [
      'INVALID_CREDENTIALS',
      'INVALID_TOKEN',
      'EXPIRED_TOKEN',
      'INVALID_REFRESH',
      'EXPIRED_REFRESH',
      'REUSED_REFRESH',
      'USER_GONE',
      'EMAIL_TAKEN',
      'FORBIDDEN',
      'ACCOUNT_SUSPENDED',
      'BOOTSTRAP_NOT_ALLOWED',
      'INVALID_PASSWORD',
    ]
    expect(AUTH_ERROR_CODES).toEqual(expect.arrayContaining(expected))
  })

  it('has no duplicates', () => {
    expect(new Set(AUTH_ERROR_CODES).size).toBe(AUTH_ERROR_CODES.length)
  })
})

describe('isAuthErrorCode', () => {
  it('accepts every known code', () => {
    for (const code of AUTH_ERROR_CODES) {
      expect(isAuthErrorCode(code)).toBe(true)
    }
  })

  it('rejects unknown strings and non-strings', () => {
    for (const value of ['ENOENT', 'invalid_token', '', 'toString', 0, null, undefined, {}, []]) {
      expect(isAuthErrorCode(value)).toBe(false)
    }
  })
})

describe('isAuthError', () => {
  it('accepts a real AuthError and narrows the type', () => {
    const err: unknown = new AuthError('EXPIRED_TOKEN', 'access token expired')
    expect(isAuthError(err)).toBe(true)
    if (isAuthError(err)) {
      expectTypeOf(err).toEqualTypeOf<AuthError>()
      expect(err.code).toBe('EXPIRED_TOKEN')
    }
  })

  it('accepts a structurally identical error from a different class', () => {
    const foreign = makeForeignAuthError('REUSED_REFRESH')
    expect(foreign instanceof AuthError).toBe(false)
    expect(isAuthError(foreign)).toBe(true)
  })

  it('rejects a Node-style system error that only carries a string code', () => {
    const enoent = Object.assign(new Error('ENOENT: no such file or directory'), {
      code: 'ENOENT',
      errno: -2,
      syscall: 'open',
    })
    expect(isAuthError(enoent)).toBe(false)
  })

  it('rejects an error named AuthError whose code is not a known code', () => {
    expect(isAuthError(makeForeignAuthError('ENOENT'))).toBe(false)
    expect(isAuthError(Object.assign(new Error('x'), { name: 'AuthError' }))).toBe(false)
  })

  it('rejects an error with a known code but a different name', () => {
    expect(isAuthError(Object.assign(new Error('x'), { code: 'FORBIDDEN' }))).toBe(false)
  })

  it('rejects non-errors', () => {
    const lookalike = {
      name: 'AuthError',
      code: 'FORBIDDEN',
      message: 'not an Error',
    }
    for (const value of [lookalike, 'AuthError', 42, null, undefined, [], () => undefined]) {
      expect(isAuthError(value)).toBe(false)
    }
  })
})
