import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import {
  AuthService,
  memoryRefreshTokenStore,
  memoryUsersStore,
  type RefreshTokenStore,
} from '../../src/auth/index.js'

const EMAIL = 'a@b.c'
const PASSWORD = 'good-password'

/**
 * Builds a service whose store runs `between` exactly once, in the window
 * between refresh()'s findByHash and its atomic claim. That is where a
 * revocation (or a concurrent rotation) makes the claim come back lost.
 */
function makeRacingService(
  between: (inner: RefreshTokenStore, family: string) => Promise<void>,
  strip?: (store: RefreshTokenStore) => void,
) {
  const users = memoryUsersStore()
  const inner = memoryRefreshTokenStore()
  let armed = false
  let family = ''
  const racing: RefreshTokenStore = {
    ...inner,
    findByHash: async (hash) => {
      const row = await inner.findByHash(hash)
      if (row) family = row.family
      return row
    },
    revokeIfActive: async (id) => {
      if (armed) {
        armed = false
        await between(inner, family)
      }
      return inner.revokeIfActive(id)
    },
  }
  strip?.(racing)
  const jwtSecret = randomBytes(32)
  const svc = new AuthService({ jwtSecret, users, refreshTokens: racing })
  // Same stores and secret, no interception: plays the other request.
  const peer = new AuthService({ jwtSecret, users, refreshTokens: inner })
  return {
    svc,
    peer,
    inner,
    arm: () => {
      armed = true
    },
  }
}

describe('AuthService.refresh: lost rotation claim', () => {
  it('family revoked between the read and the claim: no sibling is minted', async () => {
    const { svc, inner, arm } = makeRacingService((store, family) => store.revokeFamily(family))
    await svc.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
    const pair = await svc.login(EMAIL, PASSWORD)
    const family = (await inner.findByHash(hashOf(pair.refreshToken)))!.family

    arm()
    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })

    // Nothing live was left behind in the revoked family.
    expect(await inner.hasActiveInFamily(family)).toBe(false)
    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
  })

  it('row revoked on its own between the read and the claim: no sibling is minted', async () => {
    // A per-user or bulk sweep revokes rows one by one rather than by family.
    let rowId = ''
    const { svc, inner, arm } = makeRacingService((store) => store.revoke(rowId))
    await svc.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
    const pair = await svc.login(EMAIL, PASSWORD)
    const row = (await inner.findByHash(hashOf(pair.refreshToken)))!
    rowId = row.id

    arm()
    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
    expect(await inner.hasActiveInFamily(row.family)).toBe(false)
  })

  it('a sweep that also kills an older sibling leaves the whole family dead', async () => {
    const { svc, peer, inner, arm } = makeRacingService((store, family) =>
      store.revokeFamily(family),
    )
    await svc.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
    const first = await svc.login(EMAIL, PASSWORD)
    const second = await peer.refresh(first.refreshToken)
    const sibling = await peer.refresh(first.refreshToken)
    const family = (await inner.findByHash(hashOf(first.refreshToken)))!.family

    arm()
    await expect(svc.refresh(second.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
    expect(await inner.hasActiveInFamily(family)).toBe(false)
    await expect(svc.refresh(sibling.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
  })

  it('genuine concurrent rotation (winner rotated, live successor) still gets a sibling pair', async () => {
    let raw = ''
    let winner: Awaited<ReturnType<AuthService['refresh']>> | undefined
    const { svc, peer, arm } = makeRacingService(async () => {
      winner = await peer.refresh(raw)
    })
    await svc.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
    const pair = await svc.login(EMAIL, PASSWORD)
    raw = pair.refreshToken

    arm()
    const sibling = await svc.refresh(pair.refreshToken)

    expect(winner).toBeDefined()
    expect(sibling.refreshToken).not.toBe(winner!.refreshToken)
    // Both pairs are live and the family is intact.
    await expect(svc.verifyAccess(sibling.accessToken)).resolves.toMatchObject({
      role: 'platform_admin',
    })
    await expect(svc.refresh(sibling.refreshToken)).resolves.toBeDefined()
    await expect(svc.refresh(winner!.refreshToken)).resolves.toBeDefined()
  })

  it('store without hasActiveInFamily: a lost claim stays strict REUSED_REFRESH', async () => {
    let raw = ''
    const { svc, peer, arm } = makeRacingService(
      async () => {
        await peer.refresh(raw)
      },
      (store) => {
        delete (store as { hasActiveInFamily?: unknown }).hasActiveInFamily
      },
    )
    await svc.provisionFirstAdmin({ email: EMAIL, password: PASSWORD })
    const pair = await svc.login(EMAIL, PASSWORD)
    raw = pair.refreshToken

    arm()
    await expect(svc.refresh(pair.refreshToken)).rejects.toMatchObject({
      code: 'REUSED_REFRESH',
    })
  })
})

function hashOf(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}
