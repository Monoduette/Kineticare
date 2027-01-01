import { getHeapStatistics } from 'node:v8'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { register } from '../instrumentation'

const { info, warn } = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }))
vi.mock('../lib/logger', () => ({ logger: { info, warn, child: () => ({ info, warn }) } }))
vi.mock('../lib/alerts/install', () => ({ installAlertSink: vi.fn() }))
vi.mock('../env', () => ({ assertRequiredEnv: vi.fn() }))

const event = 'runtime_memory_snapshot'
const snapshots = () => info.mock.calls.filter(([name]) => name === event)
const originalSignals = new Set(process.listeners('SIGTERM'))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('NEXT_PHASE', undefined)
  vi.stubEnv('ENABLE_MEMORY_MONITOR', 'true')
})

afterEach(() => {
  for (const listener of process.listeners('SIGTERM')) {
    if (!originalSignals.has(listener)) process.off('SIGTERM', listener)
  }
  // Az újratöltésálló állapot a modulok után is megmaradna a tesztfolyamatban.
  Reflect.deleteProperty(process, Symbol.for('kineticare.runtime.memoryMonitor'))
  vi.clearAllTimers()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

describe('Next register – folyamatmemória', () => {
  it.each([
    [undefined, 'nodejs', undefined],
    ['false', 'nodejs', undefined],
    ['1', 'nodejs', undefined],
    ['true', 'edge', undefined],
    ['true', 'nodejs', 'phase-production-build'],
  ])('nem ütemez ezen a környezeten (%s, %s, %s)', async (flag, runtime, phase) => {
    vi.stubEnv('ENABLE_MEMORY_MONITOR', flag)
    vi.stubEnv('NEXT_RUNTIME', runtime)
    vi.stubEnv('NEXT_PHASE', phase)
    await register()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ütemezési hiba mellett is elindul a bolt, a kivétel tartalma nem kerül a naplóba', async () => {
    vi.spyOn(globalThis, 'setInterval').mockImplementationOnce(() => {
      throw new Error('DUMMY-private')
    })
    await expect(register()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith('runtime_memory_monitor_unavailable')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('DUMMY-private')
  })

  it('újratöltéskor is egyetlen, leállást nem gátló időzítő mér, hibás minta után folytatja', async () => {
    const interval = vi.spyOn(globalThis, 'setInterval')
    const mib = 1_048_576
    const usage = vi.spyOn(process, 'memoryUsage').mockReturnValue({
      rss: 32.5 * mib,
      heapUsed: 7 * mib,
      heapTotal: 10 * mib,
      external: 4 * mib,
      arrayBuffers: 3 * mib,
    })
    vi.spyOn(process, 'uptime').mockReturnValue(321.7)
    await register()
    vi.resetModules()
    await (await import('../instrumentation')).register()
    expect(vi.getTimerCount()).toBe(1)
    expect(interval.mock.results[0].value.hasRef()).toBe(false)
    vi.advanceTimersByTime(299_999)
    expect(snapshots()).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(snapshots()).toEqual([
      [
        event,
        {
          event,
          rssMiB: 32.5,
          heapUsedMiB: 7,
          heapTotalMiB: 10,
          externalMiB: 4,
          arrayBuffersMiB: 3,
          heapSizeLimitMiB: getHeapStatistics().heap_size_limit / mib,
          uptimeSeconds: 321,
        },
      ],
    ])
    usage.mockImplementationOnce(() => {
      throw new Error('DUMMY-private')
    })
    vi.advanceTimersByTime(300_000)
    expect(snapshots()).toHaveLength(1)
    vi.advanceTimersByTime(300_000)
    expect(snapshots()).toHaveLength(2)
    info.mockImplementationOnce(() => {
      throw new Error('DUMMY-private')
    })
    expect(() => vi.advanceTimersByTime(600_000)).not.toThrow()
    expect(snapshots()).toHaveLength(4)
    expect(JSON.stringify([info.mock.calls, warn.mock.calls])).not.toContain('DUMMY-private')
  })
})
