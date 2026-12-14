import { randomUUID } from 'node:crypto'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../shared/repository/appearance/repo-badge-color'
import type { Repo, RepoKind, RepoVcsKind } from '../../../shared/repository/repo-types'

export function createLocalProjectRecord(input: {
  path: string
  kind: RepoKind
  displayName: string
  vcsKind?: RepoVcsKind
  detected?: Pick<Repo, 'repoIcon' | 'gitRemoteIdentity' | 'upstream'>
}): Repo {
  return {
    id: randomUUID(),
    path: input.path,
    displayName: input.displayName,
    badgeColor: DEFAULT_REPO_BADGE_COLOR,
    ...input.detected,
    addedAt: Date.now(),
    kind: input.kind,
    ...(input.vcsKind ? { vcsKind: input.vcsKind } : {}),
    ...(input.kind === 'git'
      ? {
          externalWorktreeVisibilityLegacy: false,
          // Explicit imports are ready host setups; legacy-repo is reserved for migrated records.
          projectHostSetupMethod: 'imported-existing-folder' as const
        }
      : {})
  }
}
