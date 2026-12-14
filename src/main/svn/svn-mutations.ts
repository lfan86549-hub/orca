import { rm } from 'node:fs/promises'
import * as path from 'node:path'
import { formatSvnError, svnExecFileUtf8 } from './svn-exec'
import { getSvnStatus } from './svn-status'

function normalizeInputPaths(filePaths: readonly string[]): string[] {
  return [...new Set(filePaths.filter((p) => p.length > 0))]
}

/** Schedules unversioned files for addition; already-versioned files are skipped via --force. */
export async function svnStageFiles(
  worktreePath: string,
  filePaths: readonly string[]
): Promise<void> {
  const targets = normalizeInputPaths(filePaths)
  if (targets.length === 0) {
    return
  }
  await svnExecFileUtf8(['add', '--parents', '--force', '--non-interactive', '--', ...targets], {
    cwd: worktreePath
  })
}

/** Reverts newly added files back to unversioned without deleting working-tree contents. */
export async function svnUnstageFiles(
  worktreePath: string,
  filePaths: readonly string[]
): Promise<void> {
  const targets = normalizeInputPaths(filePaths)
  if (targets.length === 0) {
    return
  }
  const status = await getSvnStatus(worktreePath)
  const addedSet = new Set(
    status.entries.filter((entry) => entry.status === 'added').map((entry) => entry.path)
  )
  const toUnadd = targets.filter((p) => addedSet.has(p.replaceAll('\\', '/')))
  if (toUnadd.length === 0) {
    return
  }
  await svnExecFileUtf8(['revert', '--non-interactive', '--', ...toUnadd], {
    cwd: worktreePath
  })
}

/** Reverts tracked modifications/deletions and removes unversioned files. */
export async function svnDiscardFiles(
  worktreePath: string,
  filePaths: readonly string[]
): Promise<void> {
  const targets = normalizeInputPaths(filePaths)
  if (targets.length === 0) {
    return
  }
  const status = await getSvnStatus(worktreePath)
  const untrackedSet = new Set(
    status.entries.filter((entry) => entry.status === 'untracked').map((entry) => entry.path)
  )
  const trackedTargets: string[] = []
  const untrackedTargets: string[] = []
  for (const filePath of targets) {
    if (untrackedSet.has(filePath.replaceAll('\\', '/'))) {
      untrackedTargets.push(filePath)
    } else {
      trackedTargets.push(filePath)
    }
  }
  if (trackedTargets.length > 0) {
    await svnExecFileUtf8(['revert', '--non-interactive', '--', ...trackedTargets], {
      cwd: worktreePath
    })
  }
  for (const relPath of untrackedTargets) {
    await rm(path.join(worktreePath, relPath), { recursive: true, force: true })
  }
}

export async function svnCommit(
  worktreePath: string,
  message: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await svnExecFileUtf8(['commit', '-m', message, '--non-interactive'], {
      cwd: worktreePath,
      timeoutMs: 120_000
    })
    return { success: true }
  } catch (error) {
    return { success: false, error: formatSvnError(error, 'SVN commit failed') }
  }
}

export async function svnUpdate(
  worktreePath: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await svnExecFileUtf8(['update', '--non-interactive'], {
      cwd: worktreePath,
      timeoutMs: 120_000
    })
    return { success: true }
  } catch (error) {
    return { success: false, error: formatSvnError(error, 'SVN update failed') }
  }
}

export async function svnCheckout(
  repoUrl: string,
  targetDir: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await svnExecFileUtf8(['checkout', '--non-interactive', repoUrl, targetDir], {
      timeoutMs: 300_000
    })
    return { success: true }
  } catch (error) {
    return { success: false, error: formatSvnError(error, 'SVN checkout failed') }
  }
}
