/**
 * A böngésző a `popovertarget` gombot már a szerver-HTML alapján kezeli.
 * A React dokumentumszintű figyelője az első pointerdown, touchstart vagy
 * click közben szinkron módon hidratálhatja az oldalt, így a böngésző csak
 * ennek végeztével tudja végrehajtani a nyitást. A Next ezt a fájlt a
 * hidratálás előtt futtatja.
 *
 * Csak a natív nyitógomb korai koppintása marad ki a dokumentumszintű
 * eseménykezelésből. Az alapműveletet végig a böngésző végzi. A MobileNav
 * az első effektjében a már nyitott állapotot is átveszi.
 *
 * https://github.com/reactwg/react-18/discussions/130
 * https://developer.mozilla.org/en-US/docs/Web/API/Event/stopPropagation
 */
function keepMobileToggleNativeUntilHydrated() {
  if (
    !('showPopover' in HTMLElement.prototype) ||
    window.matchMedia('(min-width: 900px)').matches
  ) {
    return
  }

  const menu = document.querySelector('.kc-site-header .kc-nav-mobile')
  const toggle = menu?.querySelector<HTMLButtonElement>(
    ':scope > button[popovertarget="kc-mobile-menu"][popovertargetaction="toggle"]',
  )
  const drawer = toggle?.popoverTargetElement
  if (!drawer && document.readyState === 'loading') {
    // A korán futó klienskód a streamelt fejlécet még megelőzheti.
    document.addEventListener('DOMContentLoaded', prepareMobileToggle, { once: true })
    return
  }
  if (
    !menu ||
    menu.hasAttribute('data-hydrated') ||
    !toggle ||
    !(drawer instanceof HTMLElement) ||
    drawer.popover !== 'manual' ||
    !menu.contains(drawer)
  ) {
    return
  }

  const listeners = new AbortController()
  const observer = new MutationObserver(release)
  // Megszakadt hidratálásnál se maradjon a lapon a figyelő.
  const timeout = window.setTimeout(release, 10_000)
  function release() {
    listeners.abort()
    observer.disconnect()
    window.clearTimeout(timeout)
  }

  const keepNative = (event: Event) => {
    if (menu.hasAttribute('data-hydrated')) {
      release()
      return
    }
    if (event.isTrusted && event.target instanceof Node && toggle.contains(event.target)) {
      event.stopPropagation()
    }
  }

  observer.observe(menu, { attributes: true, attributeFilter: ['data-hydrated'] })
  window.addEventListener('pagehide', release, { once: true, signal: listeners.signal })
  const events = [
    'pointerdown',
    'pointerup',
    'touchstart',
    'touchend',
    'mousedown',
    'mouseup',
    'click',
  ]
  for (const type of events) {
    window.addEventListener(type, keepNative, {
      capture: true,
      passive: true,
      signal: listeners.signal,
    })
  }
}

function prepareMobileToggle() {
  try {
    keepMobileToggleNativeUntilHydrated()
  } catch {
    // Hibás vagy hiányos böngészőtámogatásnál a Next induljon a szokásos módon.
  }
}

prepareMobileToggle()
