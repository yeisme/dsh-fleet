import { defineRoute } from '../router.js'
import {
  MIGRATION_ID,
  defaultMigrationJournalPath,
  readMigrationJournal,
} from '../../bridge/v25-herdr-purge.js'

export const domain = 'migrations'

export function registerRoutes(deps = {}) {
  const sync = () => deps?.workspaceSync ?? null
  const journalPath = () => deps?.migrationJournalPath
    ?? sync()?.getMigrationJournalPath?.()
    ?? defaultMigrationJournalPath({ env: deps.env, home: deps.home })

  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/migrations',
      handler: async ({ url }) => {
        const dryRunParam = url?.searchParams?.get('dryRun')
        const dryRun = dryRunParam === '1' || dryRunParam === 'true'
        const controller = sync()
        const journal = await readMigrationJournal(journalPath())

        if (dryRun) {
          const preview = typeof controller?.runV25HerdrPurge === 'function'
            ? await controller.runV25HerdrPurge({ dryRun: true })
            : { ok: false, migration: MIGRATION_ID, reason: 'host-unavailable', dryRun: true }
          return {
            ok: true,
            dryRun: true,
            migrations: {
              [MIGRATION_ID]: {
                state: journal?.state ?? 'pending',
                journal,
                preview,
              },
            },
          }
        }

        return {
          ok: true,
          dryRun: false,
          migrations: {
            [MIGRATION_ID]: {
              state: journal?.state ?? 'pending',
              journal,
            },
          },
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/migrations/v25-herdr-purge/rollback',
      policy: { confirm: true },
      handler: async () => {
        const controller = sync()
        if (typeof controller?.rollbackV25HerdrPurge !== 'function') {
          return {
            ok: false,
            migration: MIGRATION_ID,
            reason: 'host-unavailable',
            message: 'workspace sync is unavailable for migration rollback',
          }
        }
        return await controller.rollbackV25HerdrPurge()
      },
    }),
  ]
}
