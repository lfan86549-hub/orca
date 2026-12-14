import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findSvnWcRoot, getSvnInfo, isSvnWorktree } from './svn-detect'
import { getSvnDiff } from './svn-diff'
import {
  svnCheckout,
  svnCommit,
  svnDiscardFiles,
  svnStageFiles,
  svnUnstageFiles,
  svnUpdate
} from './svn-mutations'
import { getSvnStatus } from './svn-status'

function hasSvnCli(): boolean {
  try {
    execFileSync('svn', ['--version', '--quiet'], { stdio: 'ignore', windowsHide: true })
    execFileSync('svnadmin', ['--version', '--quiet'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

describe.skipIf(!hasSvnCli())('SVN provider integration', () => {
  let tmpRoot: string
  let repoDir: string
  let wcDir: string
  let repoUrl: string

  beforeAll(async () => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-svn-test-'))
    repoDir = path.join(tmpRoot, 'repo')
    wcDir = path.join(tmpRoot, 'wc')
    execFileSync('svnadmin', ['create', repoDir], { windowsHide: true })
    repoUrl = pathToFileURL(repoDir).href
    const checkout = await svnCheckout(repoUrl, wcDir)
    expect(checkout.success).toBe(true)

    writeFileSync(path.join(wcDir, 'hello.txt'), 'line 1\nline 2\n', 'utf8')
    await svnStageFiles(wcDir, ['hello.txt'])
    const initialCommit = await svnCommit(wcDir, 'initial commit')
    expect(initialCommit.success).toBe(true)
    const updated = await svnUpdate(wcDir)
    expect(updated.success).toBe(true)
  })

  afterAll(() => {
    if (tmpRoot && existsSync(tmpRoot)) {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('detects SVN working copy root and reads svn info', async () => {
    expect(await isSvnWorktree(wcDir)).toBe(true)
    expect(await findSvnWcRoot(wcDir)).toBe(wcDir)
    const info = await getSvnInfo(wcDir)
    expect(info?.revision).toBe('1')
    expect(info?.repoUrl).toContain('repo')
  })

  it('reports modified, untracked, and staged entries and builds text diff', async () => {
    writeFileSync(path.join(wcDir, 'hello.txt'), 'line 1\nline 2 edited\n', 'utf8')
    writeFileSync(path.join(wcDir, 'notes.txt'), 'brand new\n', 'utf8')

    const status = await getSvnStatus(wcDir)
    expect(status.readError).toBeUndefined()
    expect(status.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'hello.txt', status: 'modified', area: 'unstaged' }),
        expect.objectContaining({ path: 'notes.txt', status: 'untracked', area: 'untracked' })
      ])
    )

    const diff = await getSvnDiff(wcDir, 'hello.txt')
    expect(diff.kind).toBe('text')
    if (diff.kind === 'text') {
      expect(diff.originalContent).toBe('line 1\nline 2\n')
      expect(diff.modifiedContent).toBe('line 1\nline 2 edited\n')
    }

    await svnStageFiles(wcDir, ['notes.txt'])
    const stagedStatus = await getSvnStatus(wcDir)
    expect(stagedStatus.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'notes.txt', status: 'added', area: 'staged' })
      ])
    )

    await svnUnstageFiles(wcDir, ['notes.txt'])
    expect(existsSync(path.join(wcDir, 'notes.txt'))).toBe(true)

    await svnDiscardFiles(wcDir, ['hello.txt', 'notes.txt'])
    expect(readFileSync(path.join(wcDir, 'hello.txt'), 'utf8')).toBe('line 1\nline 2\n')
    expect(existsSync(path.join(wcDir, 'notes.txt'))).toBe(false)
  })

  it('commits staged and modified files to SVN', async () => {
    writeFileSync(path.join(wcDir, 'hello.txt'), 'line 1\nline 2 committed\n', 'utf8')
    const commitRes = await svnCommit(wcDir, 'update hello')
    expect(commitRes.success).toBe(true)

    const cleanStatus = await getSvnStatus(wcDir)
    expect(cleanStatus.entries).toHaveLength(0)
  })
})
