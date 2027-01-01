// Csak a helyi mérőprogram gyermekfolyamatában fut. Nincs alkalmazásimport.
import { subscribe } from 'node:diagnostics_channel'
import { PerformanceObserver, constants } from 'node:perf_hooks'
import { Socket } from 'node:net'

if (
  !process.send ||
  process.env.DATABASE_URI !== 'postgresql://kineticare_ci@127.0.0.1:56481/kc_seed'
) {
  throw new Error('Csak az elkülönített helyi mérőprogram töltheti be.')
}

// A tesztgépen a kimenő hálózatot is le kell zárni.
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof options === 'object' ? options.host : args[1]
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error('A mérésben csak helyi kapcsolat engedélyezett.')
  }
  return connect.apply(this, args)
}

// A 16.4.6-os optimizer a CJS Sharp toBuffer() eredményét várja.
// A már betöltött példányt figyeljük, a Payload ESM útját nem számoljuk bele.
let sharp
subscribe('tracing:module.require:end', ({ id, parentFilename, result }) => {
  if (
    sharp ||
    id !== 'sharp' ||
    !parentFilename?.endsWith('/next/dist/server/image-optimizer/transform.js')
  )
    return
  sharp = result
  const toBuffer = sharp.prototype.toBuffer
  sharp.prototype.toBuffer = function (...args) {
    const start = performance.now()
    const output = toBuffer.apply(this, args)
    if (output instanceof Promise) {
      output.then(
        () => process.send({ type: 'encode', ms: performance.now() - start }),
        () => process.send({ type: 'encodeError' }),
      )
    }
    return output
  }
})

new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    if (entry.detail.kind === constants.NODE_PERFORMANCE_GC_MAJOR) {
      process.send({ type: 'afterMajor', heap: process.memoryUsage().heapUsed })
    }
  }
}).observe({ entryTypes: ['gc'] })

function sample() {
  const pool = globalThis._payload?.get('default')?.payload?.db?.pool
  process.send({
    type: 'sample',
    ...process.memoryUsage(),
    cpu: process.cpuUsage(),
    uptime: process.uptime(),
    instances: globalThis._payload?.size ?? 0,
    crons: globalThis._payload?.get('default')?.payload?.crons?.length,
    connections: pool?.totalCount,
    waiting: pool?.waitingCount,
    cache: sharp?.cache().memory.current,
    queue: sharp?.counters().queue,
  })
}
sample()
setInterval(sample, 5000).unref()
