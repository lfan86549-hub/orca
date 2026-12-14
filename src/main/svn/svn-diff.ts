import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import type { GitDiffResult } from '../../shared/git/diff/git-diff-compare-types'
import { buildDiffResult } from '../git/source-control/diffs/diff-result'
import { svnExecFileBuffer } from './svn-exec'

const MAX_DIFF_BYTES = 10 * 1024 * 1024

function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const inspectLen = Math.min(buf.length, 8192)
  for (let i = 0; i < inspectLen; i += 1) {
    if (buf[i] === 0) {
      return true
    }
  }
  return false
}

async function readSvnBaseSide(
  worktreePath: string,
  filePath: string
): Promise<{ content: string; isBinary: boolean; tooLarge: boolean }> {
  try {
    const { stdout } = await svnExecFileBuffer(
      ['cat', '-r', 'BASE', '--non-interactive', '--', filePath],
      { cwd: worktreePath, maxBuffer: MAX_DIFF_BYTES + 1024 }
    )
    if (stdout.length > MAX_DIFF_BYTES) {
      return { content: '', isBinary: true, tooLarge: true }
    }
    if (isLikelyBinaryBuffer(stdout)) {
      return { content: '', isBinary: true, tooLarge: false }
    }
    return { content: stdout.toString('utf8'), isBinary: false, tooLarge: false }
  } catch {
    // Unversioned or newly added files have no BASE revision in SVN.
    return { content: '', isBinary: false, tooLarge: false }
  }
}

async function readWorkingTreeSide(
  worktreePath: string,
  filePath: string
): Promise<{ content: string; isBinary: boolean; tooLarge: boolean; deleted: boolean }> {
  const fullPath = path.join(worktreePath, filePath)
  try {
    const fileStat = await stat(fullPath)
    if (fileStat.size > MAX_DIFF_BYTES) {
      return { content: '', isBinary: true, tooLarge: true, deleted: false }
    }
    const buf = await readFile(fullPath)
    if (isLikelyBinaryBuffer(buf)) {
      return { content: '', isBinary: true, tooLarge: false, deleted: false }
    }
    return { content: buf.toString('utf8'), isBinary: false, tooLarge: false, deleted: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { content: '', isBinary: false, tooLarge: false, deleted: true }
    }
    throw error
  }
}

export async function getSvnDiff(worktreePath: string, filePath: string): Promise<GitDiffResult> {
  const [original, modified] = await Promise.all([
    readSvnBaseSide(worktreePath, filePath),
    readWorkingTreeSide(worktreePath, filePath)
  ])
  const result = buildDiffResult(
    original.content,
    modified.content,
    original.isBinary,
    modified.isBinary,
    filePath,
    original.tooLarge || modified.tooLarge
  )
  if (result.kind === 'binary' && modified.deleted) {
    return { ...result, modifiedDeleted: true }
  }
  return result
}
