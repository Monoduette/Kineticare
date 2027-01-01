// Ugyanazt az elemet a React újból csatolhatja. A WeakSet nem tartja életben.
const retried = new WeakSet<HTMLImageElement>()

/** Csak a Next helyi, nyilvános képútjain próbálkozunk. Az eredeti fájlt sosem kérjük le. */
function isPublicImage(url: string): boolean {
  if (!url.startsWith(`${location.origin}/_next/image?`)) return false
  const sources = new URL(url).searchParams.getAll('url')
  return (
    sources.length === 1 &&
    /^\/(?:media\/|assets\/|_next\/static\/media\/|api\/media\/file\/[^/]+$)/.test(sources[0]) &&
    !/[\\%?#]|\/\.{1,2}(?:\/|$)/.test(sources[0])
  )
}

// Az img error esemény önmagában nem bizonyít átmeneti hibát (pl. 404).
// Betelt vagy hiányos időzítési pufferből régi 502-t nem használunk fel.
function lastGatewayError(url: string) {
  const entry = performance.getEntriesByName?.(url, 'resource').at(-1) as
    PerformanceResourceTiming | undefined
  if (entry?.responseStatus === 502 && performance.now() - entry.responseEnd <= 5000) {
    return entry.responseEnd
  }
}

/** React 19 ref. Egy képelemen legfeljebb egy újrapróbálkozás, a srcset megtartásával. */
export function watchImageGatewayError(image: HTMLImageElement | null) {
  if (!image || retried.has(image)) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const onError = () => {
    if (timer !== undefined || !image.complete || image.naturalWidth) return
    const { currentSrc, srcset, sizes } = image
    const src = image.getAttribute('src')
    if (!src || !isPublicImage(currentSrc)) return
    const failedAt = lastGatewayError(currentSrc)
    if (failedAt === undefined) return
    timer = setTimeout(() => {
      if (
        image.isConnected &&
        image.complete &&
        !image.naturalWidth &&
        image.currentSrc === currentSrc &&
        image.getAttribute('src') === src &&
        image.srcset === srcset &&
        image.sizes === sizes &&
        lastGatewayError(currentSrc) === failedAt
      ) {
        retried.add(image)
        image.setAttribute('src', src)
      }
    }, 1000)
  }
  image.addEventListener('error', onError)
  // Az SSR-ben megadott kép akár a hidratálás előtt is hibázhatott.
  if (image.complete && !image.naturalWidth) onError()
  return () => {
    image.removeEventListener('error', onError)
    clearTimeout(timer)
  }
}
