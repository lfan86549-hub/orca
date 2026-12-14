import type { JiraIssue, JiraProject, JiraViewer } from '../../shared/jira/jira-types'
import { JiraApiError, jiraRequest, type JiraClientForSite } from './authenticated-request'
import { asFiniteNumber, asString, type JiraRecord } from './jira-record-pages'
import {
  buildFallbackLegacyIssue,
  isPlainObject,
  mapLegacyAlpha1Issue,
  mapLegacyAlpha1Project,
  readLegacyAvatarUrl
} from './jira-legacy-alpha1-mapping'

export { mapLegacyAlpha1Issue, unwrapLegacyAlpha1Fields } from './jira-legacy-alpha1-mapping'

export const LEGACY_ALPHA1_BASE_PATH = '/rest/api/2.0.alpha1'
export const LEGACY_ALPHA1_SESSION_PATH = '/rest/auth/1/session'
export const LEGACY_ALPHA1_READ_ONLY_ERROR = 'This legacy Jira 4.4 site is read-only in Orca.'

const LEGACY_ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*-\d+$/
const LEGACY_SEARCH_PAGE_SIZE = 20
const LEGACY_MAX_ISSUES = 50
const LEGACY_MAX_SEARCH_PAGES = 10
const LEGACY_DETAIL_CONCURRENCY = 4

export function isValidLegacyIssueKey(key: string): boolean {
  return LEGACY_ISSUE_KEY_PATTERN.test(key)
}

type LegacyJsonRequester = (path: string) => Promise<unknown>

async function requestLegacyJson(request: LegacyJsonRequester, path: string): Promise<JiraRecord> {
  let data: unknown
  try {
    data = await request(path)
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new JiraApiError('Jira returned a non-JSON response.', 200)
    }
    throw error
  }
  if (!isPlainObject(data)) {
    throw new JiraApiError('Jira returned an invalid JSON response.', 200)
  }
  return data
}

/**
 * Verifies legacy Jira 4.4 identity via `/rest/auth/1/session` and `/rest/api/2.0.alpha1/serverInfo`.
 * Rejects 200 HTML, missing `name`, and username mismatches; optionally enriches from legacy `/user`.
 */
export async function verifyLegacyAlpha1CredentialsWithRequester(
  request: LegacyJsonRequester,
  expectedUsername: string,
  options?: { checkServerInfo?: boolean }
): Promise<JiraViewer> {
  const normalizedExpected = expectedUsername.trim()
  if (!normalizedExpected) {
    throw new JiraApiError('Username is required for legacy Jira 4.4 authentication.', 401)
  }

  const session = await requestLegacyJson(request, LEGACY_ALPHA1_SESSION_PATH)
  const sessionName = asString(session.name).trim()
  if (!sessionName) {
    throw new JiraApiError('Jira session did not return an authenticated username.', 401)
  }
  if (sessionName.toLowerCase() !== normalizedExpected.toLowerCase()) {
    throw new JiraApiError('Jira session identity did not match the entered username.', 401)
  }

  if (options?.checkServerInfo !== false) {
    // Confirm the legacy alpha1 REST prefix is reachable without trusting serverInfo.baseUrl.
    await requestLegacyJson(request, `${LEGACY_ALPHA1_BASE_PATH}/serverInfo`)
  }

  let displayName = sessionName
  let email: string | null = null
  let userAvatarUrl: string | undefined
  try {
    const userRecord = await requestLegacyJson(
      request,
      `${LEGACY_ALPHA1_BASE_PATH}/user?username=${encodeURIComponent(sessionName)}`
    )
    displayName = asString(userRecord.displayName) || sessionName
    email = typeof userRecord.emailAddress === 'string' ? userRecord.emailAddress : null
    userAvatarUrl = readLegacyAvatarUrl(userRecord)
  } catch (error) {
    if (error instanceof JiraApiError && error.status === 401) {
      throw error
    }
  }

  return {
    accountId: sessionName,
    displayName,
    email,
    ...(userAvatarUrl ? { avatarUrl: userAvatarUrl } : {})
  }
}

export async function readLegacyAlpha1Projects(
  entry: JiraClientForSite,
  signal?: AbortSignal
): Promise<JiraProject[]> {
  const response = await jiraRequest<unknown>(
    entry,
    `${LEGACY_ALPHA1_BASE_PATH}/project`,
    signal ? { signal } : undefined
  )
  if (!Array.isArray(response)) {
    throw new Error('Jira returned an invalid project list.')
  }
  return response
    .filter((item) => isPlainObject(item) && Boolean(asString(item.key)))
    .map((project) => mapLegacyAlpha1Project(project, entry.site))
}

export async function readLegacyAlpha1Issue(
  entry: JiraClientForSite,
  key: string,
  signal?: AbortSignal
): Promise<JiraIssue> {
  const trimmedKey = key.trim()
  if (!isValidLegacyIssueKey(trimmedKey)) {
    throw new JiraApiError('Invalid Jira issue key.', 400)
  }
  const issue = await jiraRequest<JiraRecord>(
    entry,
    `${LEGACY_ALPHA1_BASE_PATH}/issue/${encodeURIComponent(trimmedKey)}`,
    signal ? { signal } : undefined
  )
  if (!isPlainObject(issue) || !asString(issue.key)) {
    throw new JiraApiError('Jira returned an invalid issue payload.', 200)
  }
  return mapLegacyAlpha1Issue(entry.site, issue)
}

type LegacySearchPage = {
  startAt?: number
  maxResults?: number
  total?: number
  issues?: unknown[]
}

async function runBoundedDetailFetches(
  entry: JiraClientForSite,
  keys: readonly string[],
  signal?: AbortSignal
): Promise<JiraIssue[]> {
  const results: JiraIssue[] = Array.from({ length: keys.length })
  let nextIndex = 0

  const worker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) {
        throw new Error('Jira issue search aborted')
      }
      const index = nextIndex
      if (index >= keys.length) {
        return
      }
      nextIndex += 1
      const key = keys[index]
      try {
        results[index] = await readLegacyAlpha1Issue(entry, key, signal)
      } catch (error) {
        if (signal?.aborted || (error instanceof JiraApiError && error.status === 401)) {
          throw error
        }
        console.warn('[jira] legacy detail hydration failed for', key, error)
        results[index] = buildFallbackLegacyIssue(entry.site, key)
      }
    }
  }

  const workerCount = Math.min(LEGACY_DETAIL_CONCURRENCY, keys.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}

export async function searchLegacyAlpha1Issues(
  entry: JiraClientForSite,
  jql: string,
  limit: number,
  signal?: AbortSignal
): Promise<JiraIssue[]> {
  const boundedLimit = Math.min(Math.max(1, limit), LEGACY_MAX_ISSUES)
  const keys: string[] = []
  const seenKeys = new Set<string>()
  let startAt = 0

  for (let page = 0; page < LEGACY_MAX_SEARCH_PAGES && keys.length < boundedLimit; page += 1) {
    if (signal?.aborted) {
      throw new Error('Jira issue search aborted')
    }
    const maxResults = Math.min(LEGACY_SEARCH_PAGE_SIZE, boundedLimit - keys.length)
    const params = new URLSearchParams({
      jql,
      startAt: String(startAt),
      maxResults: String(maxResults)
    })
    const response = await jiraRequest<LegacySearchPage>(
      entry,
      `${LEGACY_ALPHA1_BASE_PATH}/search?${params.toString()}`,
      signal ? { signal } : undefined
    )
    if (!isPlainObject(response) || !Array.isArray(response.issues)) {
      throw new Error('Jira returned an invalid search page.')
    }
    const pageIssues = response.issues
    if (pageIssues.length === 0) {
      break
    }
    for (const item of pageIssues) {
      if (!isPlainObject(item)) {
        continue
      }
      const key = asString(item.key).trim()
      if (key && isValidLegacyIssueKey(key) && !seenKeys.has(key)) {
        seenKeys.add(key)
        keys.push(key)
      }
    }
    const total = asFiniteNumber(response.total)
    const effectivePageSize = asFiniteNumber(response.maxResults)
    startAt += pageIssues.length
    if (total !== null) {
      if (startAt >= total) {
        break
      }
    } else if (
      effectivePageSize === null ||
      effectivePageSize <= 0 ||
      pageIssues.length < effectivePageSize
    ) {
      break
    }
  }

  if (keys.length === 0) {
    return []
  }
  return runBoundedDetailFetches(entry, keys.slice(0, boundedLimit), signal)
}
