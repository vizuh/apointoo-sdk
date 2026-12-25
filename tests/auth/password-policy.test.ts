import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import * as authIndex from '../../src/auth/index.js'
import * as password from '../../src/auth/password.js'
import * as policy from '../../src/auth/password-policy.js'
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  validatePassword,
} from '../../src/auth/password-policy.js'
import { AuthError } from '../../src/auth/types.js'

const POLICY_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../src/auth/password-policy.ts',
)

/** Every module specifier a source file imports or re-exports, including type-only and dynamic. */
function importSpecifiers(source: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const patterns = [
    /\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  return patterns.flatMap((re) => [...withoutComments.matchAll(re)].map((m) => m[1] as string))
}

/** Maps a relative `.js` specifier (NodeNext style) back to its `.ts` source file. */
function resolveRelative(fromFile: string, specifier: string): string {
  const target = resolve(dirname(fromFile), specifier)
  const candidates = [target.replace(/\.js$/, '.ts'), target, `${target}.ts`]
  const found = candidates.find((c) => existsSync(c))
  if (!found) throw new Error(`cannot resolve ${specifier} from ${fromFile}`)
  return found
}

/** Walks relative imports transitively; returns visited files and any non-relative specifiers. */
function walkImports(entry: string): { files: string[]; external: string[] } {
  const files = new Set<string>()
  const external = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.pop() as string
    if (files.has(file)) continue
    files.add(file)
    for (const specifier of importSpecifiers(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        queue.push(resolveRelative(file, specifier))
      } else {
        external.add(`${specifier} (in ${file})`)
      }
    }
  }
  return { files: [...files], external: [...external] }
}

describe('auth/password-policy', () => {
  describe('limits', () => {
    it('exports the documented bounds', () => {
      expect(MIN_PASSWORD_LENGTH).toBe(8)
      expect(MAX_PASSWORD_LENGTH).toBe(1024)
    })
  })

  describe('validatePassword', () => {
    it('accepts passwords at both boundaries', () => {
      expect(() => validatePassword('a'.repeat(MIN_PASSWORD_LENGTH))).not.toThrow()
      expect(() => validatePassword('a'.repeat(MAX_PASSWORD_LENGTH))).not.toThrow()
      expect(validatePassword('correct horse battery')).toBeUndefined()
    })

    it.each([undefined, null, 12345678, {}, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']])(
      'rejects non-string input %j',
      (value) => {
        expect(() => validatePassword(value)).toThrow(AuthError)
        expect(() => validatePassword(value)).toThrow('password must be a string')
      },
    )

    it('rejects a password one char below the minimum', () => {
      const attempt = () => validatePassword('a'.repeat(MIN_PASSWORD_LENGTH - 1))
      expect(attempt).toThrow(AuthError)
      expect(attempt).toThrow('password must be at least 8 characters')
    })

    it('rejects a password one char above the maximum', () => {
      const attempt = () => validatePassword('a'.repeat(MAX_PASSWORD_LENGTH + 1))
      expect(attempt).toThrow(AuthError)
      expect(attempt).toThrow('password must be at most 1024 characters')
    })

    it('throws AuthError with code INVALID_PASSWORD', () => {
      try {
        validatePassword('short')
        expect.unreachable('validatePassword should have thrown')
      } catch (err) {
        expect(err).toBeInstanceOf(AuthError)
        expect((err as AuthError).code).toBe('INVALID_PASSWORD')
      }
    })
  })

  describe('backwards-compatible re-exports', () => {
    it('password.ts re-exports the same references', () => {
      expect(password.validatePassword).toBe(policy.validatePassword)
      expect(password.MIN_PASSWORD_LENGTH).toBe(policy.MIN_PASSWORD_LENGTH)
      expect(password.MAX_PASSWORD_LENGTH).toBe(policy.MAX_PASSWORD_LENGTH)
    })

    it('the auth barrel exports the same references', () => {
      expect(authIndex.validatePassword).toBe(policy.validatePassword)
      expect(authIndex.validatePassword).toBe(password.validatePassword)
      expect(authIndex.MIN_PASSWORD_LENGTH).toBe(policy.MIN_PASSWORD_LENGTH)
      expect(authIndex.MAX_PASSWORD_LENGTH).toBe(policy.MAX_PASSWORD_LENGTH)
      expect(authIndex.hashPassword).toBe(password.hashPassword)
      expect(authIndex.verifyPassword).toBe(password.verifyPassword)
    })

    it('hashPassword still enforces the policy', async () => {
      await expect(password.hashPassword('short')).rejects.toMatchObject({
        code: 'INVALID_PASSWORD',
      })
    })
  })

  describe('browser-safe import graph', () => {
    it('detects bare and builtin specifiers (walker self-check)', () => {
      const sample = [
        "import { hash } from '@node-rs/argon2'",
        "import type { X } from 'some-pkg'",
        "import 'side-effect-pkg'",
        "export * from 'node:crypto'",
        "const m = await import('dynamic-pkg')",
        "const r = require('cjs-pkg')",
        "import { y } from './local.js'",
        "// import { z } from 'commented-out'",
      ].join('\n')
      expect(importSpecifiers(sample).sort()).toEqual(
        [
          '@node-rs/argon2',
          'some-pkg',
          'side-effect-pkg',
          'node:crypto',
          'dynamic-pkg',
          'cjs-pkg',
          './local.js',
        ].sort(),
      )
    })

    it('imports only relative files, transitively', () => {
      const { files, external } = walkImports(POLICY_FILE)
      expect(external).toEqual([])
      // Guards against the walker silently visiting nothing.
      expect(files).toContain(POLICY_FILE)
      expect(files.some((f) => f.endsWith('/src/auth/types.ts'))).toBe(true)
    })

    it('would flag the hashing module, which pulls in the native binding', () => {
      const { external } = walkImports(resolve(dirname(POLICY_FILE), 'password.ts'))
      expect(external.some((e) => e.startsWith('@node-rs/argon2'))).toBe(true)
    })
  })
})
