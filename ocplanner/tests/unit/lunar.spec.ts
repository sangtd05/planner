import { describe, expect, it } from 'vitest'
import { lunarDateLabel, solarToLunar } from '../../src/ics/lunar'

describe('solarToLunar', () => {
  it('matches known Vietnamese lunar dates', () => {
    expect(solarToLunar(21, 12, 2026)).toEqual({ day: 13, month: 11, year: 2026, leap: false })
    expect(solarToLunar(17, 2, 2026)).toEqual({ day: 1, month: 1, year: 2026, leap: false })
    expect(solarToLunar(10, 2, 2024)).toEqual({ day: 1, month: 1, year: 2024, leap: false })
    expect(solarToLunar(15, 8, 2026)).toEqual({ day: 3, month: 7, year: 2026, leap: false })
  })

  it('formats the week header label', () => {
    expect(lunarDateLabel('2026-12-21')).toBe('(13/11)')
    expect(lunarDateLabel('2026-12-27')).toBe('(19/11)')
    expect(lunarDateLabel('not-a-date')).toBe('')
  })
})
