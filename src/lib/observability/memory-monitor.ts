import { getHeapStatistics } from 'node:v8'
import { isMainThread } from 'node:worker_threads'

import { logger } from '../logger'

const timerKey = Symbol.for('kineticare.runtime.memoryMonitor')
const MiB = 1_048_576

function snapshot(): void {
  try {
    const { rss, heapUsed, heapTotal, external, arrayBuffers } = process.memoryUsage()
    logger.info('runtime_memory_snapshot', {
      event: 'runtime_memory_snapshot',
      rssMiB: rss / MiB,
      heapUsedMiB: heapUsed / MiB,
      heapTotalMiB: heapTotal / MiB,
      externalMiB: external / MiB,
      arrayBuffersMiB: arrayBuffers / MiB,
      heapSizeLimitMiB: getHeapStatistics().heap_size_limit / MiB,
      uptimeSeconds: Math.floor(process.uptime()),
    })
  } catch {
    // A logger is hibázhat. Nincs nyers kivétel, a következő ütemben újra mérünk.
  }
}

export function startMemoryMonitor(): void {
  // Több szerverbundle és modul-újratöltés is ugyanazt a folyamatot használja.
  const owner = process as NodeJS.Process & { [timerKey]?: NodeJS.Timeout }
  if (!isMainThread || owner[timerKey]) return
  const timer = setInterval(snapshot, 300_000)
  timer.unref()
  owner[timerKey] = timer
}
