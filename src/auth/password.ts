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
