import type { FieldAccess } from 'payload'

import { parentCourseIdsOf } from '../lib/course-family'
import { hasOwnerRole, hasStaffOrOwnerRole, type RoleUser } from './roles'

/**
 * Tulajdonosi döntés (Norbi, 2026-11-28): a témakurzus árát, rejtését és
 * megjelenését a munkatárs (a Katák) is beállíthatja. A teljes program és
 * minden más kurzus ezen mezői továbbra is csak a tulajdonoséi.
 *
 * Témakurzus az a kurzus, amelynek TÁROLT sorában a „Teljes program, amelynek
 * része” mező ki van töltve. Ezt a mezőt csak a tulajdonos írhatja (a
 * varázsló szerveroldali fehérlistája is csak egy témakurzus nélküli,
 * közvetlen programot fogad el), így a munkatárs a saját mentésével nem tehet
 * egy kurzust témakurzussá.
 *
 * Csak frissítéshez: a `doc` a tárolt sor (payload/dist/fields/hooks/
 * beforeValidate/promise.js, `doc: policyDoc`). Létrehozáskor a beküldött adat
 * még a munkatárs saját, szűretlen `parentCourses`-át is tartalmazhatná, ezért
 * a create-hozzáférés marad tulajdonosi.
 */
export function staffMayEditTopicCourse(
  user: RoleUser | null | undefined,
  storedDoc: unknown,
): boolean {
  if (hasOwnerRole(user)) return true
  if (!hasStaffOrOwnerRole(user)) return false
  if (typeof storedDoc !== 'object' || storedDoc === null) return false
  return parentCourseIdsOf(storedDoc as { parentCourses?: unknown }).length > 0
}

export const ownerOrStaffOnTopicCourseFieldAccess: FieldAccess = ({ req, doc }) =>
  staffMayEditTopicCourse(req.user, doc)
