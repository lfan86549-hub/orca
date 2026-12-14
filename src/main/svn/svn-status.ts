import * as path from 'node:path'
import type {
  GitFileStatus,
  GitStagingArea,
  GitStatusEntry,
  GitStatusResult
} from '../../shared/git/status/git-status-types'
import { getSvnInfo } from './svn-detect'
import { formatSvnError, svnExecFileUtf8 } from './svn-exec'

function decodeXmlAttr(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
}

function normalizeSvnRelativePath(rawPath: string, worktreePath: string): string {
  const resolved = path.isAbsolute(rawPath) ? path.relative(worktreePath, rawPath) : rawPath
  return resolved.replaceAll('\\', '/').replace(/^\.\//, '')
}

function mapSvnItemToGitEntry(
  relPath: string,
  item: string
): Omit<GitStatusEntry, 'path'> | null {
  switch (item) {
    case 'modified':
      return { status: 'modified', area: 'unstaged' }
    case 'added':
      // SVN `add` already schedules a file for commit, matching Orca's staged bucket.
      return { status: 'added', area: 'staged' }
    case 'replaced':
      return { status: 'modified', area: 'staged' }
    case 'deleted':
    case 'missing':
      return { status: 'deleted', area: 'unstaged' }
    case 'unversioned':
      return { status: 'untracked', area: 'untracked' }
    case 'conflicted':
      return {
        status: 'modified',
        area: 'unstaged',
        conflictKind: 'both_modified',
        conflictStatus: 'unresolved'
      }
    default:
      return null
  }
}

export function parseSvnStatusXml(xml: string, worktreePath: string): GitStatusEntry[] {
  const entries: GitStatusEntry[] = []
  const entryRegex = /<entry\b[^>]*\bpath="([^"]+)"[^>]*>([\s\S]*?)<\/entry>/g
  let match: RegExpExecArray | null
  while ((match = entryRegex.exec(xml)) !== null) {
    const rawPath = decodeXmlAttr(match[1])
    const body = match[2]
    const wcStatusMatch = body.match(/<wc-status\b([^>]*)>/)
    if (!wcStatusMatch) {
      continue
    }
    const attrs = wcStatusMatch[1]
    const itemMatch = attrs.match(/\bitem="([^"]+)"/)
    if (!itemMatch) {
      continue
    }
    const item = itemMatch[1]
    const treeConflicted = /\btree-conflicted="true"/.test(attrs)
    const relPath = normalizeSvnRelativePath(rawPath, worktreePath)
    if (!relPath || relPath === '.' || relPath.startsWith('..')) {
      continue
    }

    if (treeConflicted) {
      entries.push({
        path: relPath,
        status: 'modified' as GitFileStatus,
        area: 'unstaged' as GitStagingArea,
        conflictKind: 'both_modified',
        conflictStatus: 'unresolved'
      })
      continue
    }

    const mapped = mapSvnItemToGitEntry(relPath, item)
    if (mapped) {
      entries.push({ path: relPath, ...mapped })
    }
  }
  return entries
}

export async function getSvnStatus(
  worktreePath: string,
  options?: { signal?: AbortSignal }
): Promise<GitStatusResult> {
  try {
    const [{ stdout }, info] = await Promise.all([
      svnExecFileUtf8(['status', '--xml', '--non-interactive'], {
        cwd: worktreePath,
        signal: options?.signal
      }),
      getSvnInfo(worktreePath, options)
    ])
    const entries = parseSvnStatusXml(stdout, worktreePath)
    const cleanedRelativeUrl = info?.relativeUrl?.replace(/^\^\/?/, '').trim()
    const branchLabel = cleanedRelativeUrl ? `svn:${cleanedRelativeUrl}` : 'svn'
    return {
      entries,
      conflictOperation: 'unknown',
      ...(info ? { head: `r${info.revision}`, branch: branchLabel } : { branch: 'svn' })
    }
  } catch (error) {
    return {
      entries: [],
      conflictOperation: 'unknown',
      branch: 'svn',
      readError: formatSvnError(error, 'Failed to read SVN status')
    }
  }
}
