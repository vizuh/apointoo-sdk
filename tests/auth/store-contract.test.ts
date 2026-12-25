import { describe, expect, it } from 'vitest'

import {
  memoryRefreshTokenStore,
  memoryUsersStore,
  type RefreshTokenStore,
  type User,
  type UsersStore,
} from '../../src/auth/index.js'
import {
  authServiceContract,
  type ContractCheck,
  refreshTokenStoreContract,
  usersStoreContract,
} from '../../src/auth/testing.js'

/**
 * Checks the SDK's own memory stores currently violate. They run under
 * `it.fails`, so the suite stays green while the defect stays visible: the
 * day a store is fixed, its entry here starts failing and must be removed.
 */
const KNOWN_MEMORY_STORE_FAILURES: ReadonlySet<string> = new Set([
])

function register(checks: readonly ContractCheck[]): void {
  for (const check of checks) {
    const test = KNOWN_MEMORY_STORE_FAILURES.has(check.name) ? it.fails : it
    test(check.name, check.run)
  }
}

function find(checks: readonly ContractCheck[], fragment: string): ContractCheck {
  const check = checks.find((c) => c.name.includes(fragment))
  if (!check) throw new Error(`no contract check named like "${fragment}"`)
  return check
}

describe('store contract: memoryRefreshTokenStore', () => {
  register(refreshTokenStoreContract(memoryRefreshTokenStore))
})

describe('store contract: memoryUsersStore', () => {
  register(usersStoreContract(memoryUsersStore))
})

describe('store contract: AuthService over the memory stores', () => {
  register(
    authServiceContract(() => ({
      users: memoryUsersStore(),
      refreshTokens: memoryRefreshTokenStore(),
    })),
  )
})

describe('store contract: shape', () => {
  const suites = {
    refreshTokens: refreshTokenStoreContract(memoryRefreshTokenStore),
    users: usersStoreContract(memoryUsersStore),
    service: authServiceContract(() => ({
      users: memoryUsersStore(),
      refreshTokens: memoryRefreshTokenStore(),
    })),
  }

  it('every check has a unique, non-empty name', () => {
    const names = Object.values(suites).flatMap((checks) => checks.map((c) => c.name))
    expect(names.every((n) => n.length > 0)).toBe(true)
    expect(new Set(names).size).toBe(names.length)
  })

  it('every known failure names a real check', () => {
    const names = new Set(Object.values(suites).flatMap((checks) => checks.map((c) => c.name)))
    for (const known of KNOWN_MEMORY_STORE_FAILURES) expect(names.has(known)).toBe(true)
  })

  it('honours the concurrency option', () => {
    const checks = refreshTokenStoreContract(memoryRefreshTokenStore, {
      concurrency: 4,
    })
    expect(checks.some((c) => c.name.includes('4 concurrent revokeIfActive'))).toBe(true)
  })

  it('accepts an async factory', async () => {
    const checks = refreshTokenStoreContract(async () => memoryRefreshTokenStore())
    await expect(find(checks, 'concurrent revokeIfActive').run()).resolves.toBeUndefined()
  })
})

describe('store contract: catches broken stores', () => {
  /** Read-then-write `revokeIfActive`: the classic non-atomic implementation. */
  function nonAtomicStore(): RefreshTokenStore {
    const inner = memoryRefreshTokenStore()
    const hashById = new Map<string, string>()
    return {
      ...inner,
      async insert(input) {
        const token = await inner.insert(input)
        hashById.set(token.id, token.tokenHash)
        return token
      },
      async revokeIfActive(id) {
        const hash = hashById.get(id)
        const current = hash === undefined ? null : await inner.findByHash(hash)
        if (!current || current.revokedAt !== null) return false
        // The gap between the read and the write is where a database round
        // trip would sit.
        await new Promise((resolve) => setImmediate(resolve))
        await inner.revoke(id)
        return true
      },
    }
  }

  /** Counts expired tokens as active. */
  function expiryBlindStore(): RefreshTokenStore {
    const inner = memoryRefreshTokenStore()
    const families = new Map<string, Set<string>>()
    return {
      ...inner,
      async insert(input) {
        const token = await inner.insert(input)
        const hashes = families.get(token.family) ?? new Set<string>()
        hashes.add(token.tokenHash)
        families.set(token.family, hashes)
        return token
      },
      async hasActiveInFamily(family) {
        for (const hash of families.get(family) ?? []) {
          const token = await inner.findByHash(hash)
          if (token && token.revokedAt === null) return true
        }
        return false
      },
    }
  }

  it('a non-atomic revokeIfActive fails the concurrency check', async () => {
    const checks = refreshTokenStoreContract(nonAtomicStore)
    await expect(find(checks, 'concurrent revokeIfActive').run()).rejects.toThrow(
      /revokeIfActive must be atomic: expected exactly one of 16 concurrent callers to get true, but 16 did/,
    )
  })

  it('a non-atomic revokeIfActive still passes the sequential checks, so only the race exposes it', async () => {
    const checks = refreshTokenStoreContract(nonAtomicStore)
    for (const check of checks) {
      if (check.name.includes('concurrent revokeIfActive')) continue
      await check.run()
    }
  })

  it('a hasActiveInFamily that ignores expiry fails the expiry check', async () => {
    const checks = refreshTokenStoreContract(expiryBlindStore)
    await expect(find(checks, 'expired but unrevoked').run()).rejects.toThrow(
      /hasActiveInFamily\(only an expired token\): expected false, got true/,
    )
  })

  it('a users store without unique emails fails the uniqueness checks', async () => {
    // A store that keeps no email index of its own and never rejects an insert.
    const noUniqueEmails = () => {
      const rows: User[] = []
      const inner = memoryUsersStore()
      const store: UsersStore = {
        ...inner,
        findByEmail: async (email) => rows.find((u) => u.email === email.toLowerCase()) ?? null,
        findById: async (id) => rows.find((u) => u.id === id) ?? null,
        insert: async (input) => {
          const now = new Date()
          const user: User = { ...input, id: `usr_${rows.length + 1}`, createdAt: now, updatedAt: now }
          rows.push(user)
          return user
        },
      }
      return store
    }
    const checks = usersStoreContract(noUniqueEmails)
    await expect(find(checks, 'insert rejects a second user').run()).rejects.toThrow(
      /insert must reject a duplicate email/,
    )
    await expect(find(checks, 'concurrent inserts of one email').run()).rejects.toThrow(
      /email must be unique/,
    )
  })
})
