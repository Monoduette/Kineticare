import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { watchImageGatewayError } from '../components/content/image-gateway-error'

const origin = 'https://kineticare.invalid'
const url = (source: string) => `${origin}/_next/image?url=${encodeURIComponent(source)}&w=640&q=75`
const photo = url('/api/media/file/kep.webp')

function failedImage(currentSrc: string, ...statuses: (number | undefined)[]) {
  const image = Object.assign(new EventTarget(), {
    currentSrc,
    isConnected: true,
    complete: true,
    srcset: 'kep 640w',
    sizes: '100vw',
    entries: statuses.map((responseStatus) => ({ responseStatus, responseEnd: 100 })),
    naturalWidth: 0,
    getAttribute: () => currentSrc,
    setAttribute: vi.fn(),
  })
  vi.stubGlobal('performance', {
    now: () => 150,
    getEntriesByName: (name: string, type: string) =>
      name === currentSrc && type === 'resource' ? image.entries : [],
  })
  return Object.assign(image, {
    mount: () => watchImageGatewayError(image as unknown as HTMLImageElement),
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('location', { origin })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Nyilvános Next-kép átmeneti hibája', () => {
  it('betöltés közben csak a legutóbbi 502 után, késleltetve és egyszer próbálkozik', () => {
    const image = failedImage(photo, 200, 502)
    image.complete = false
    const dispose = image.mount()
    image.complete = true
    image.dispatchEvent(new Event('error'))
    vi.advanceTimersByTime(999)
    expect(image.setAttribute).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    image.dispatchEvent(new Event('error'))
    vi.runAllTimers()
    dispose?.()
    const remount = image.mount()
    vi.runAllTimers()
    expect(image.setAttribute).toHaveBeenCalledExactlyOnceWith('src', photo)
    remount?.()
  })

  it.each([
    [photo, [502, 404]],
    [photo, [403]],
    [photo, [429]],
    [photo, [200]],
    [photo, [undefined]],
    [photo, []],
    [url('/api/course-files/file/vedett.png'), [502]],
    [url('/media/../api/course-files/file/vedett.png'), [502]],
    [url('/media/%2e%2e/vedett.png'), [502]],
    [url('/api/media/file/kep.webp?v=2'), [502]],
    [url('https://masik.invalid/kep.png'), [502]],
    [photo.replace(origin, 'https://masik.invalid'), [502]],
    [`${origin}/media/kep.png`, [502]],
  ] as const)('tiltott vagy nem igazolt kérés nem ismétlődik (%s, %s)', (src, statuses) => {
    const image = failedImage(src, ...statuses)
    const dispose = image.mount()
    vi.runAllTimers()
    expect(image.setAttribute).not.toHaveBeenCalled()
    dispose?.()
  })

  it('a leválasztás törli a függő kérést és az eseményfigyelőt', () => {
    const image = failedImage(photo, 502)
    const dispose = image.mount()
    dispose?.()
    image.dispatchEvent(new Event('error'))
    vi.runAllTimers()
    expect(image.setAttribute).not.toHaveBeenCalled()
  })

  it.each(['currentSrc', 'srcset', 'sizes', 'új válasz', 'régi minta'])(
    'időközben megváltozott %s esetén elmarad az újrakérés',
    (field) => {
      const image = failedImage(photo, 502)
      const dispose = image.mount()
      if (field === 'új válasz') image.entries.push({ responseStatus: 404, responseEnd: 120 })
      if (field === 'régi minta') vi.spyOn(performance, 'now').mockReturnValue(10_000)
      if (field === 'currentSrc' || field === 'srcset' || field === 'sizes') image[field] = 'másik'
      vi.runAllTimers()
      expect(image.setAttribute).not.toHaveBeenCalled()
      dispose?.()
    },
  )
})
