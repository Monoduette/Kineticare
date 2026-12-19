'use client'

import { useListDrawerContext } from '@payloadcms/ui'
import type { ReactNode } from 'react'

/**
 * A Payload a gyűjtemény saját listanézetét a kapcsolatválasztó fiókban is
 * megjeleníti (például a blogbejegyzés szövegszerkesztőjében a „Kapcsolat”
 * blokknál, @payloadcms/next/dist/views/List/handleServerFunction.js). Ott sor
 * kiválasztása kell, nem a Kurzusok lap, ezért a fiókban a Payload alap
 * listája marad. A fiókot csak a kliens ismeri (ListDrawerContext).
 */
export function FiokbanAlapLista({ alap, children }: { alap: ReactNode; children: ReactNode }) {
  const { isInDrawer } = useListDrawerContext()
  return isInDrawer ? alap : children
}
