'use client'

import { Button, useAuth, useDocumentInfo, useFormFields } from '@payloadcms/ui'
import { reduceFieldsToValues } from 'payload/shared'
import type { CSSProperties } from 'react'

import { hasOwnerRole } from '../../access/roles'
import type { Product } from '../../payload-types'
import {
  courseEditorialChecklist,
  editorialGroups,
  groupTally,
  OWNER_PENDING_LABEL,
  STAFF_DONE_MESSAGE,
  type EditorialCheck,
} from './course-editorial-checklist'
import { TemakurzusVarazsloSiker } from './TemakurzusVarazsloSiker'

/**
 * A kurzusszerkesztő „Kurzus áttekintése” doboza (UI-mező, nem tárol adatot).
 *
 * K42 (admin-audit, 2026-09-22):
 * - Az állapotjel (✓ / !) mellett mindig ott a szöveg („Rendben”,
 *   „Ellenőrizendő”): a jel díszítés, a jelentést a szöveg hordozza (WCAG 2.2
 *   SC 1.4.1; GOV.UK Warning text: ikon aria-hidden, szöveges jelentés,
 *   https://design-system.service.gov.uk/components/warning-text/).
 * - Az „Árazás” sor az akció állapotát is mutatja, és egy gombbal az „Ár és
 *   hozzáférés” fülre visz, ahol javítható (NN/g, Visibility of System Status:
 *   https://www.nngroup.com/articles/visibility-system-status/). A Payload
 *   fülei nem URL-címezhetők (@payloadcms/ui Tabs: sima <button>), ezért ez
 *   gomb, és a fül saját gombját nyomja meg, majd oda viszi a fókuszt.
 *
 * Két csoport (UX-követelmények 3.1.7, 2026-11-28): „Ezt te intézed” és „A
 * tulajdonosra vár: ár, közzététel”. A tulajdonosi sorok mezőit a munkatárs
 * nem írhatja, ezért nála a kész sor „Rendben”, a többi „A tulajdonosra vár”,
 * ugrógomb nélkül: a sor olvasható marad, mert ebből tudja meg, hogy a kurzus
 * nem az ő hibájából nem látszik (Carbon, Disabled states: a jogosultságon
 * kívüli tartalom csak olvashatóan, https://carbondesignsystem.com/patterns/disabled-states/;
 * GOV.UK Complete multiple tasks: a még nem kezdhető feladat sora nem link,
 * https://design-system.service.gov.uk/patterns/complete-multiple-tasks/).
 * A tulajdonosnak a saját sorai a mai módon viselkednek (ugrógombbal).
 */

const statusStyle: CSSProperties = { display: 'block', fontWeight: 600 }

/** A fül gombja a feliratáról (a hibaszámláló-jelvény a felirat után állhat). */
export function findEditorTabButton(root: ParentNode, label: string): HTMLButtonElement | null {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('.tabs-field__tab-button'))
  return buttons.find((button) => button.textContent?.trim().startsWith(label)) ?? null
}

function openEditorTab(label: string): void {
  const button = findEditorTabButton(document, label)
  if (!button) return
  button.click()
  // Animáció nélkül (prefers-reduced-motion mellett is helyes), középre, hogy
  // a ragadós fejléc ne takarja (WCAG 2.2 SC 2.4.11).
  button.scrollIntoView({ block: 'center' })
  button.focus({ preventScroll: true })
}

type RowStatus = 'rendben' | 'ellenorizendo' | 'tulajdonosra-var'

const STATUS_TEXT: Record<RowStatus, string> = {
  rendben: 'Rendben',
  ellenorizendo: 'Ellenőrizendő',
  'tulajdonosra-var': OWNER_PENDING_LABEL,
}

function rowStatus(item: EditorialCheck, isOwner: boolean): RowStatus {
  if (item.ready) return 'rendben'
  return item.owner === 'tulajdonos' && !isOwner ? 'tulajdonosra-var' : 'ellenorizendo'
}

const listStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 14rem), 1fr))',
  gap: '0.75rem 1rem',
  padding: 0,
  listStyle: 'none',
}

export function CourseEditorialChecklist() {
  const fields = useFormFields(([fields]) => fields)
  const { user } = useAuth<{ id: number | string; role?: string | null }>()
  const { id } = useDocumentInfo()
  const isOwner = hasOwnerRole(user)
  const summary = courseEditorialChecklist(reduceFieldsToValues(fields, true) as Partial<Product>)
  const groups = editorialGroups(summary.items, isOwner)
  const [staffGroup, ownerGroup] = groups
  const staffDone = !isOwner && staffGroup.remaining === 0 && ownerGroup.remaining > 0
  return (
    <section
      aria-label="Szerkesztői ellenőrzőlista"
      style={{ marginBottom: '1.5rem', color: 'var(--theme-elevation-800)' }}
    >
      {typeof id === 'number' ? <TemakurzusVarazsloSiker docId={id} /> : null}
      {/* A lap első szakaszcíme a dokumentum h1-e után: h2 (WCAG 2.2 SC 1.3.1,
          axe heading-order), a megszokott h3-méretben (Payload type.scss %h3). */}
      <h2 style={{ fontSize: 'var(--base)', lineHeight: 'calc(var(--base) * 1.2)' }}>
        Kurzus áttekintése
      </h2>
      <p>Szerkesztői tájékoztató. A közzététel külön tulajdonosi döntés.</p>
      {groups.map((group) => (
        <div data-kc-csoport={group.owner} key={group.owner}>
          <h3 style={{ fontSize: 'var(--base)', margin: '1rem 0 0.25rem' }}>{group.title}</h3>
          <p style={{ margin: '0 0 0.5rem' }}>{groupTally(group)}</p>
          <ul style={listStyle}>
            {group.items.map((item) => {
              const status = rowStatus(item, isOwner)
              const canJump = item.tab !== undefined && (item.owner === 'munkatars' || isOwner)
              return (
                <li key={item.key} style={{ overflowWrap: 'anywhere' }}>
                  <strong>{item.label}</strong>
                  <span data-kc-allapot={status} style={statusStyle}>
                    <span aria-hidden="true">{status === 'rendben' ? '✓' : '!'}</span>{' '}
                    {STATUS_TEXT[status]}
                  </span>
                  <span style={{ display: 'block' }}>{item.detail}</span>
                  {canJump ? (
                    <Button
                      buttonStyle="secondary"
                      margin={false}
                      onClick={() => openEditorTab(item.tab ?? '')}
                      size="small"
                    >
                      Ugrás az „{item.tab}” fülre
                    </Button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      {staffDone ? <p data-kc-uzenet="munkatars-kesz">{STAFF_DONE_MESSAGE}</p> : null}
      <p>
        Tananyag forrása: {summary.source === 'legacy' ? 'korábbi videólista' : 'modulok és leckék'}
        .
      </p>
      {summary.hiddenLegacyCount > 0 ? (
        <p role="status">
          A modulok leckéi elfedik a korábbi lista {summary.hiddenLegacyCount} videóját. A korábbi
          adatok megmaradtak.
        </p>
      ) : null}
    </section>
  )
}
