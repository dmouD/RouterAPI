import { z } from 'zod'
import { reactions, versions } from '../src/lib/releases.ts'
import type { Store } from './store.ts'

const selection = z.object({
  version: z.enum(versions),
  reaction: z.enum(reactions),
  selected: z.boolean(),
})
export function react(db: Store, owner: string, input: unknown) {
  const { version, reaction, selected } = selection.parse(input)
  if (selected) db.run('INSERT OR IGNORE INTO votes VALUES(?,?,?)', owner, version, reaction)
  else
    db.run('DELETE FROM votes WHERE owner=? AND version=? AND reaction=?', owner, version, reaction)
  return {}
}

export function watch(db: Store, owner: string) {
  db.run(
    `INSERT INTO views VALUES(?,1,?) ON CONFLICT(owner) DO UPDATE SET
    plays=plays+1,latest=excluded.latest WHERE views.latest<excluded.latest-30000`,
    owner,
    Date.now(),
  )
  return {}
}

export function stats(db: Store, owner: string) {
  const { views } = db.one<{ views: number }>('SELECT coalesce(sum(plays),0) AS views FROM views')!
  const reactions = db
    .all<{ version: string; reaction: string; count: number; selected: number }>(
      `SELECT version,reaction,
    count(*) AS count,max(owner=?) AS selected FROM votes GROUP BY version,reaction`,
      owner,
    )
    .map((v) => ({ ...v, selected: !!v.selected }))
  return { views, reactions }
}
