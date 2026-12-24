// Tier 1 (unit): neutral attribution names alias the booking-named ones.
import { describe, expect, expectTypeOf, it } from 'vitest'
import * as root from '../../src/index.js'
import * as core from '../../src/core/index.js'
import {
  attributionChannelSchema,
  attributionSchema,
  bookingAttributionSchema,
  bookingChannelSchema,
} from '../../src/core/schemas.js'
import type {
  Attribution,
  AttributionChannel,
  BookingAttribution,
  BookingChannel,
} from '../../src/core/schemas.js'
import type {
  Attribution as TypesAttribution,
  BookingAttribution as TypesBookingAttribution,
} from '../../src/core/types.js'
import type {
  Attribution as RootAttribution,
  AttributionChannel as RootAttributionChannel,
  BookingAttribution as RootBookingAttribution,
} from '../../src/index.js'

describe('neutral attribution aliases', () => {
  it('attributionSchema is the same object as bookingAttributionSchema', () => {
    expect(attributionSchema).toBe(bookingAttributionSchema)
  })

  it('attributionChannelSchema is the same object as bookingChannelSchema', () => {
    expect(attributionChannelSchema).toBe(bookingChannelSchema)
  })

  it('parses identically under either name', () => {
    const input = {
      gclid: 'CL123',
      utmSource: 'google',
      channel: 'paid_search',
    }
    expect(attributionSchema.parse(input)).toEqual(bookingAttributionSchema.parse(input))
    expect(attributionSchema.safeParse({ notAField: 1 }).success).toBe(false)
  })

  it('Attribution and BookingAttribution are mutually assignable', () => {
    expectTypeOf<Attribution>().toEqualTypeOf<BookingAttribution>()
    const neutral: Attribution = { gclid: 'CL123' }
    const booking: BookingAttribution = neutral
    const back: Attribution = booking
    expect(back).toBe(neutral)
  })

  it('AttributionChannel and BookingChannel are mutually assignable', () => {
    expectTypeOf<AttributionChannel>().toEqualTypeOf<BookingChannel>()
    const neutral: AttributionChannel = 'paid_search'
    const booking: BookingChannel = neutral
    const back: AttributionChannel = booking
    expect(back).toBe('paid_search')
  })

  it('types re-exported from core/types and the root entry match', () => {
    expectTypeOf<TypesAttribution>().toEqualTypeOf<TypesBookingAttribution>()
    expectTypeOf<RootAttribution>().toEqualTypeOf<RootBookingAttribution>()
    expectTypeOf<RootAttributionChannel>().toEqualTypeOf<BookingChannel>()
  })

  it.each([
    ['root entry', root],
    ['core entry', core],
  ])('%s exports both the booking-named and neutral schemas', (_name, entry) => {
    expect(entry.bookingAttributionSchema).toBe(bookingAttributionSchema)
    expect(entry.attributionSchema).toBe(bookingAttributionSchema)
    expect(entry.bookingChannelSchema).toBe(bookingChannelSchema)
    expect(entry.attributionChannelSchema).toBe(bookingChannelSchema)
  })
})
