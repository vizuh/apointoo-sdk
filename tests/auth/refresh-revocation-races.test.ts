import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import {
  AuthService,
  memoryRefreshTokenStore,
  memoryUsersStore,
  type RefreshTokenStore,
  type UsersStore,
} from '../../src/auth/index.js'

const EMAIL = 'admin@example.com'
const PASSWORD = 'correct horse battery staple'
const hashOf = (raw: string) => createHash('sha256').update(raw).digest('hex')

describe('AuthService.refresh: revocation races', () => {
  it('watermark written after the pre-mint check: the new session does not survive', async () => {
    const innerUsers = memoryUsersStore()
    const tokens = memoryRefreshTokenStore()
    let watermark: Date | undefined
    let reads = 0
    let stampAfterRead = Number.POSITIVE_INFINITY
    const users: UsersStore = {
      ...innerUsers,
      findById: async (id) => {
        const user = await innerUsers.findById(id)
        reads += 1
        // The revoker stamps the watermark right after this refresh's first
        // read of the user, i.e. after the pre-mint check has passed.
        if (reads === stampAfterRead) {
          const seen = user
          watermark = new Date()
          return seen
        }
        return user && watermark ? { ...user, sessionsRevokedAt: watermark } : user
      },
    }
    const svc = new AuthService({ jwtSecret: randomBytes(32), users, refreshTokens: tokens })
    await svc.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
    const pair = await svc.login(EMAIL, PASSWORD)
    const family = (await tokens.findByHash(hashOf(pair.refreshToken)))!.family

    stampAfterRead = reads + 1
    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({ code: 'SESSION_REVOKED' })
    expect(await tokens.hasActiveInFamily(family)).toBe(false)
  })

  it('no watermark: refresh still succeeds and leaves one live session', async () => {
    const users = memoryUsersStore()
    const tokens = memoryRefreshTokenStore()
    const svc = new AuthService({ jwtSecret: randomBytes(32), users, refreshTokens: tokens })
    await svc.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
    const pair = await svc.login(EMAIL, PASSWORD)
    const next = await svc.refresh(pair.refreshToken)
    const row = (await tokens.findByHash(hashOf(next.refreshToken)))!
    expect(row.revokedAt).toBeNull()
  })

  it('slow winner: the loser is refused but the winner keeps its session', async () => {
    const users = memoryUsersStore()
    const inner = memoryRefreshTokenStore()
    const jwtSecret = randomBytes(32)
    // The winner's successor insert takes longer than the loser is willing to wait.
    let delayInsert = false
    const slow: RefreshTokenStore = {
      ...inner,
      insert: async (token) => {
        if (delayInsert) await new Promise((resolve) => setTimeout(resolve, 600))
        return inner.insert(token)
      },
    }
    const winner = new AuthService({ jwtSecret, users, refreshTokens: slow })
    // The loser reads the row while it is still live, then loses the claim.
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const gated: RefreshTokenStore = {
      ...inner,
      revokeIfActive: async (id) => {
        await gate
        return inner.revokeIfActive(id)
      },
    }
    const loser = new AuthService({ jwtSecret, users, refreshTokens: gated })

    await winner.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
    const pair = await winner.login(EMAIL, PASSWORD)
    delayInsert = true

    const losing = loser.refresh(pair.refreshToken).catch((err: unknown) => err)
    // Let the loser pass its read and reach the gated claim.
    await new Promise((resolve) => setTimeout(resolve, 20))
    const winning = winner.refresh(pair.refreshToken)
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()

    expect(await losing).toMatchObject({ code: 'REUSED_REFRESH' })
    const won = await winning
    const row = (await inner.findByHash(hashOf(won.refreshToken)))!
    expect(row.revokedAt).toBeNull()
  })
})
