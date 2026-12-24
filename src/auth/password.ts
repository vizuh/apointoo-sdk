import { randomBytes } from 'node:crypto'

import { hash, verify, type Algorithm } from '@node-rs/argon2'

import { validatePassword } from './password-policy.js'

// OWASP 2023 argon2id recommendation: m=19456 (19 MiB), t=2, p=1.
// algorithm 2 = Argon2id (Algorithm enum is const so we can't reference members at runtime).
const PARAMS = {
  algorithm: 2 as Algorithm,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
}

// The policy lives in a browser-safe module (no native import); re-exported
// here so existing imports from this file keep working.
export { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, validatePassword } from './password-policy.js'

export async function hashPassword(plain: string): Promise<string> {
  validatePassword(plain)
  return hash(plain, PARAMS)
}

export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  // Don't validate length on verify — the stored hash is what authenticates.
  // Validation runs at hash time (signup/provision) so users can't shorten
  // mid-flight. A wrong-length input here just fails the match silently.
  try {
    return await verify(stored, plain, PARAMS)
  } catch {
    return false
  }
}

// Hash of a random secret that is never kept, so no password can match it.
// Computed once per process on first use, with the same parameters as real
// hashes so a verify against it costs the same as a verify against a stored one.
let dummyHash: Promise<string> | undefined

function getDummyHash(): Promise<string> {
  if (!dummyHash) {
    const pending = hash(randomBytes(32).toString('base64url'), PARAMS)
    // Handle the rejection here so it can never surface as an unhandled
    // rejection, and forget the failed attempt so the next call retries.
    pending.catch(() => {
      if (dummyHash === pending) dummyHash = undefined
    })
    dummyHash = pending
  }
  return dummyHash
}

/**
 * Timing cover for a login whose email has no account: spends one argon2id
 * verify on the submitted password, like a wrong password for a real account
 * does, so response time does not reveal which emails are registered.
 *
 * The result carries no information and is discarded. Never throws: if the
 * dummy hash or the verify fails, only the timing cover is lost.
 */
export async function verifyAgainstDummyHash(plain: string): Promise<void> {
  try {
    await verify(await getDummyHash(), plain, PARAMS)
  } catch {
    // Ignored on purpose, see above.
  }
}
