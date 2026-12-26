import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cacheRead,
  cacheRemove,
  cacheWrite,
  setCacheStorageForTests
} from '../../src/composables/offlineCache'

class MemoryStorage implements Storage {
  private map = new Map<string, string>()

  get length(): number {
    return this.map.size
  }

  clear(): void {
    this.map.clear()
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.map.delete(key)
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
}

describe('offlineCache', () => {
  let storage: MemoryStorage

  beforeEach(() => {
    storage = new MemoryStorage()
    setCacheStorageForTests(storage)
  })

  afterEach(() => {
    setCacheStorageForTests(undefined)
  })

  it('round-trips JSON data', () => {
    cacheWrite('tasks', { calendars: [{ url: 'cal' }], tasks: [{ id: 't1' }] })

    expect(cacheRead<{ calendars: unknown[]; tasks: unknown[] }>('tasks')).toEqual({
      calendars: [{ url: 'cal' }],
      tasks: [{ id: 't1' }]
    })
  })

  it('returns null for missing or corrupt entries', () => {
    expect(cacheRead('missing')).toBeNull()
    storage.setItem('planner.cache.v1.shared.tasks', '{broken')
    expect(cacheRead('tasks')).toBeNull()
  })

  it('ignores expired entries', () => {
    storage.setItem(
      'planner.cache.v1.shared.tasks',
      JSON.stringify({ at: Date.now() - 31 * 24 * 60 * 60 * 1000, data: { tasks: [] } })
    )

    expect(cacheRead('tasks')).toBeNull()
  })

  it('drops oversized entries instead of filling local storage', () => {
    cacheWrite('tasks', { blob: 'x'.repeat(2_500_000) })

    expect(storage.length).toBe(0)
    expect(cacheRead('tasks')).toBeNull()
  })

  it('swallows quota errors and removes the stale entry', () => {
    const throwing = new MemoryStorage()
    throwing.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    setCacheStorageForTests(throwing)

    expect(() => cacheWrite('tasks', { tasks: [] })).not.toThrow()
    expect(cacheRead('tasks')).toBeNull()
  })

  it('removes a cached entry', () => {
    cacheWrite('contacts', { contacts: [] })
    cacheRemove('contacts')

    expect(cacheRead('contacts')).toBeNull()
  })

  it('does not touch storage unless a storage is active', () => {
    setCacheStorageForTests(null)

    expect(() => cacheWrite('tasks', { tasks: [] })).not.toThrow()
    expect(cacheRead('tasks')).toBeNull()
  })
})
