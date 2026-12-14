import { access } from 'node:fs/promises'
import * as path from 'node:path'
import { svnExecFileUtf8 } from './svn-exec'

export type SvnInfo = {
  wcRoot: string
  repoUrl: string
  revision: string
  relativeUrl?: string
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

/**
 * Walks up from `dirPath` to find the nearest `.svn` working copy root.
 * Returns `null` if a `.git` marker is encountered at the same or closer level
 * so Git repositories are never routed to the SVN provider.
 */
export async function findSvnWcRoot(dirPath: string): Promise<string | null> {
  let current = path.resolve(dirPath)
  while (true) {
    if (await pathExists(path.join(current, '.git'))) {
      return null
    }
    if (await pathExists(path.join(current, '.svn'))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

export async function isSvnWorktree(dirPath: string): Promise<boolean> {
  return (await findSvnWcRoot(dirPath)) !== null
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
}

function matchTag(xml: string, tagName: string): string | undefined {
  const match = xml.match(new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`))
  return match ? decodeXmlEntities(match[1].trim()) : undefined
}

export function parseSvnInfoXml(xml: string, fallbackRoot: string): SvnInfo | null {
  const revMatch = xml.match(/<entry\b[^>]*\brevision="([^"]+)"/)
  const repoUrl = matchTag(xml, 'url')
  if (!revMatch || !repoUrl) {
    return null
  }
  const wcRoot = matchTag(xml, 'wcroot-abspath') ?? fallbackRoot
  const relativeUrl = matchTag(xml, 'relative-url')
  return {
    wcRoot,
    repoUrl,
    revision: revMatch[1],
    ...(relativeUrl ? { relativeUrl } : {})
  }
}

export async function getSvnInfo(
  dirPath: string,
  options?: { signal?: AbortSignal }
): Promise<SvnInfo | null> {
  try {
    const { stdout } = await svnExecFileUtf8(['info', '--xml', '--non-interactive'], {
      cwd: dirPath,
      signal: options?.signal
    })
    return parseSvnInfoXml(stdout, dirPath)
  } catch {
    return null
  }
}
