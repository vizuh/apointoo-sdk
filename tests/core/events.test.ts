// tests/core/events.test.ts — Tier 1 (unit, pure functions)
import { describe, expect, it } from 'vitest'
import {
  DOMAIN_EVENT_TYPES,
  isDomainEventType,
  type DomainEventType,
} from '../../src/core/events.js'
import * as core from '../../src/core/index.js'
import * as root from '../../src/index.js'

describe('DOMAIN_EVENT_TYPES', () => {
  it('has no duplicates', () => {
    expect(new Set(DOMAIN_EVENT_TYPES).size).toBe(DOMAIN_EVENT_TYPES.length)
  })

  it('lists non-empty dotted event names', () => {
    expect(DOMAIN_EVENT_TYPES.length).toBeGreaterThan(0)
    for (const type of DOMAIN_EVENT_TYPES) {
      expect(type).toMatch(/^[a-z_]+(\.[a-z_]+)+$/)
    }
  })

  it('is assignable to DomainEventType[]', () => {
    const types: ReadonlyArray<DomainEventType> = DOMAIN_EVENT_TYPES
    expect(types).toContain('booking.confirmed')
    expect(types).toContain('appointment.status_changed')
  })

  it('is exported from the core and root barrels', () => {
    expect(core.DOMAIN_EVENT_TYPES).toBe(DOMAIN_EVENT_TYPES)
    expect(root.DOMAIN_EVENT_TYPES).toBe(DOMAIN_EVENT_TYPES)
    expect(core.isDomainEventType).toBe(isDomainEventType)
    expect(root.isDomainEventType).toBe(isDomainEventType)
  })
})

describe('isDomainEventType', () => {
  it('accepts every tuple member', () => {
    for (const type of DOMAIN_EVENT_TYPES) {
      expect(isDomainEventType(type)).toBe(true)
    }
  })

  it('rejects other strings', () => {
    for (const value of [
      '',
      'booking',
      'booking.unknown',
      'Booking.Confirmed',
      ' booking.confirmed',
      'booking.confirmed ',
      'booking.lifecycle.no_show',
      'toString',
      '__proto__',
    ]) {
      expect(isDomainEventType(value)).toBe(false)
    }
  })

  it('rejects non-strings', () => {
    for (const value of [
      undefined,
      null,
      0,
      1,
      true,
      {},
      [],
      ['booking.confirmed'],
      { type: 'booking.confirmed' },
      Symbol('booking.confirmed'),
    ]) {
      expect(isDomainEventType(value)).toBe(false)
    }
  })
})
