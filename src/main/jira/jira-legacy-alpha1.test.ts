import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JiraSite } from '../../shared/jira/jira-types'
import { JiraApiError } from './jira-api-error'

const { getClients, jiraRequest, requestWithCredentials } = vi.hoisted(() => ({
  getClients: vi.fn(),
  jiraRequest: vi.fn(),
  requestWithCredentials: vi.fn()
}))

vi.mock('./client', () => ({
  getClients,
  clearToken: vi.fn(),
  isAuthError: (error: unknown) => error instanceof JiraApiError && error.status === 401
}))

vi.mock('./authenticated-request', () => ({
  apiBasePath: (site: JiraSite) =>
    site.apiProtocol === 'jira-4.4-alpha1'
      ? '/rest/api/2.0.alpha1'
      : site.authType === 'server'
        ? '/rest/api/2'
        : '/rest/api/3',
  JiraApiError,
  jiraRequest,
  requestWithCredentials
}))

import { normalizeJiraSiteUrl } from './site-identity'
import { verifyJiraCredentials } from './credential-verification'
import {
  mapLegacyAlpha1Issue,
  unwrapLegacyAlpha1Fields,
  readLegacyAlpha1Projects,
  searchLegacyAlpha1Issues
} from './jira-legacy-alpha1'
import { searchIssues, listIssues } from './jira-issue-search'
import { addIssueComment, createIssue, updateIssue } from './jira-issue-mutations'
import { listFavouriteFilters } from './favourite-filters'

const LEGACY_SITE: JiraSite = {
  id: 'legacy-site-1',
  siteUrl: 'http://jira.internal.example',
  email: 'alice',
  displayName: 'Alice Example',
  accountId: 'alice',
  authType: 'server',
  apiProtocol: 'jira-4.4-alpha1'
}

const MODERN_SERVER_SITE: JiraSite = {
  id: 'modern-server-1',
  siteUrl: 'https://jira.modern.example',
  email: 'bob',
  displayName: 'Bob Modern',
  accountId: 'bob',
  authType: 'server'
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('normalizeJiraSiteUrl', () => {
  it('strips pasted Jira navigator/issue/REST paths while preserving real context paths', () => {
    expect(
      normalizeJiraSiteUrl(
        'http://jira.internal.example/secure/IssueNavigator.jspa?mode=hide&requestId=20920'
      )
    ).toBe('http://jira.internal.example')
    expect(
      normalizeJiraSiteUrl('http://jira.internal.example/jira/secure/IssueNavigator.jspa?id=1')
    ).toBe('http://jira.internal.example/jira')
    expect(normalizeJiraSiteUrl('https://jira.example.com/jira/browse/DEMO-1')).toBe(
      'https://jira.example.com/jira'
    )
    expect(normalizeJiraSiteUrl('http://jira.internal.example/jira/rest/api/2/myself')).toBe(
      'http://jira.internal.example/jira'
    )
    expect(normalizeJiraSiteUrl('http://jira.internal.example/jira/')).toBe(
      'http://jira.internal.example/jira'
    )
  })
})

describe('verifyJiraCredentials legacy 4.4 alpha1 fallback', () => {
  it('falls back to /rest/auth/1/session on 404 /rest/api/2/myself and verifies identity', async () => {
    requestWithCredentials.mockImplementation(
      async (_url: string, _email: string, _pw: string, path: string) => {
        if (path === '/rest/api/2/myself') {
          throw new JiraApiError('Not Found', 404)
        }
        if (path === '/rest/auth/1/session') {
          return { name: 'alice', self: 'http://internal-other-host/user/alice' }
        }
        if (path === '/rest/api/2.0.alpha1/serverInfo') {
          return { version: '4.4.1', baseUrl: 'http://different-host.local:8080' }
        }
        if (path === '/rest/api/2.0.alpha1/user?username=alice') {
          return {
            name: 'alice',
            displayName: 'Alice Example',
            emailAddress: 'alice@example.com',
            avatarUrl: 'http://jira.internal.example/secure/useravatar?ownerId=alice'
          }
        }
        throw new JiraApiError('Unexpected path', 404)
      }
    )

    const result = await verifyJiraCredentials(
      'http://jira.internal.example',
      'alice',
      'secret',
      'server'
    )
    expect(result.apiProtocol).toBe('jira-4.4-alpha1')
    expect(result.apiBaseUrl).toBeUndefined()
    expect(result.viewer).toEqual({
      accountId: 'alice',
      displayName: 'Alice Example',
      email: 'alice@example.com',
      avatarUrl: 'http://jira.internal.example/secure/useravatar?ownerId=alice'
    })
  })

  it('rejects 200 HTML, mismatched session name, 401, and 403', async () => {
    requestWithCredentials.mockImplementation(
      async (_u: string, _e: string, _p: string, path: string) => {
        if (path === '/rest/api/2/myself') {
          throw new JiraApiError('Not Found', 404)
        }
        throw new SyntaxError('Unexpected token < in JSON')
      }
    )
    await expect(
      verifyJiraCredentials('http://jira.internal.example', 'alice', 'secret', 'server')
    ).rejects.toThrow(/HTTP 200/)

    requestWithCredentials.mockImplementation(
      async (_u: string, _e: string, _p: string, path: string) => {
        if (path === '/rest/api/2/myself') {
          throw new JiraApiError('Not Found', 404)
        }
        return { name: 'someone-else' }
      }
    )
    await expect(
      verifyJiraCredentials('http://jira.internal.example', 'alice', 'secret', 'server')
    ).rejects.toThrow(/HTTP 401/)

    requestWithCredentials.mockRejectedValue(new JiraApiError('Unauthorized', 401))
    await expect(
      verifyJiraCredentials('http://jira.internal.example', 'alice', 'bad', 'server')
    ).rejects.toThrow(/HTTP 401/)

    requestWithCredentials.mockRejectedValue(new JiraApiError('Forbidden', 403))
    await expect(
      verifyJiraCredentials('http://jira.internal.example', 'alice', 'secret', 'server')
    ).rejects.toThrow(/HTTP 403/)
  })

  it('keeps modern Server /rest/api/2/myself unchanged when available', async () => {
    requestWithCredentials.mockResolvedValue({
      name: 'bob',
      displayName: 'Bob Modern',
      emailAddress: 'bob@example.com'
    })
    const result = await verifyJiraCredentials(
      'https://jira.modern.example',
      'bob',
      'secret',
      'server'
    )
    expect(result.apiProtocol).toBeUndefined()
    expect(result.viewer.accountId).toBe('bob')
  })
})

describe('legacy alpha1 field unwrapping and normalization', () => {
  it('unwraps direct {name,type,value} wrappers, handles missing value, and preserves nested objects', () => {
    const unwrapped = unwrapLegacyAlpha1Fields({
      summary: { name: 'Summary', type: 'java.lang.String', value: 'Synthetic title' },
      description: { name: 'Description', type: 'java.lang.String' },
      nestedCustom: {
        name: 'Custom',
        type: 'custom',
        value: { name: 'InnerName', type: 'InnerType', value: 'KeepNestedObjectIntact' }
      }
    })
    expect(unwrapped.summary).toBe('Synthetic title')
    expect(unwrapped.description).toBeUndefined()
    expect(unwrapped.nestedCustom).toEqual({
      name: 'InnerName',
      type: 'InnerType',
      value: 'KeepNestedObjectIntact'
    })
  })

  it('maps issues without fabricating missing IDs, timestamps, or statusCategory', () => {
    const issue = mapLegacyAlpha1Issue(LEGACY_SITE, {
      key: 'DEMO-42',
      self: 'http://other-internal-host/rest/api/2.0.alpha1/issue/DEMO-42',
      fields: {
        summary: { name: 'Summary', type: 'java.lang.String', value: 'Fix legacy sync' },
        description: { name: 'Description', type: 'java.lang.String' },
        project: {
          name: 'Project',
          type: 'com.atlassian.jira.project.Project',
          value: { key: 'DEMO', name: 'Demo Project', self: 'http://other/project/DEMO' }
        },
        status: {
          name: 'Status',
          type: 'com.atlassian.jira.issue.status.Status',
          value: { name: 'Open', self: 'http://other/status/1' }
        },
        priority: {
          name: 'Priority',
          type: 'com.atlassian.jira.issue.priority.Priority',
          value: { name: 'Major', self: 'http://other/priority/3' }
        },
        assignee: {
          name: 'Assignee',
          type: 'com.opensymphony.user.User',
          value: {
            name: 'alice',
            displayName: 'Alice Example',
            avatarUrl: 'http://jira.internal.example/avatar/alice.png'
          }
        },
        labels: { name: 'Labels', type: 'java.util.Set', value: ['backend'] }
      }
    })

    expect(issue.key).toBe('DEMO-42')
    expect(issue.url).toBe('http://jira.internal.example/browse/DEMO-42')
    expect(issue.title).toBe('Fix legacy sync')
    expect(issue.description).toBeUndefined()
    expect(issue.project).toMatchObject({ id: '', key: 'DEMO', name: 'Demo Project' })
    expect(issue.status).toEqual({
      id: '',
      name: 'Open',
      categoryKey: 'undefined',
      categoryName: 'No Category',
      colorName: undefined
    })
    expect(issue.priority).toEqual({ id: '', name: 'Major', iconUrl: undefined })
    expect(issue.assignee?.avatarUrl).toBe('http://jira.internal.example/avatar/alice.png')
    expect(issue.createdAt).toBe('')
    expect(issue.updatedAt).toBe('')
  })
})

describe('legacy alpha1 search, pagination, hydration, cancellation, and projects', () => {
  it('paginates GET /search with startAt, bounds detail concurrency, and degrades on single detail failure', async () => {
    let activeDetails = 0
    let maxObservedConcurrency = 0
    const detailUrls: string[] = []

    jiraRequest.mockImplementation(async (_entry, path: string) => {
      if (path.startsWith('/rest/api/2.0.alpha1/search?')) {
        const params = new URL(path, 'http://jira.internal.example').searchParams
        const startAt = Number(params.get('startAt'))
        if (startAt === 0) {
          return {
            startAt: 0,
            maxResults: 2,
            total: 3,
            issues: [
              { key: 'DEMO-1', self: 'http://untrusted-host/issue/DEMO-1' },
              { key: 'DEMO-2', self: 'http://untrusted-host/issue/DEMO-2' }
            ]
          }
        }
        return {
          startAt: 2,
          maxResults: 2,
          total: 3,
          issues: [{ key: 'DEMO-3', self: 'http://untrusted-host/issue/DEMO-3' }]
        }
      }
      if (path.startsWith('/rest/api/2.0.alpha1/issue/')) {
        detailUrls.push(path)
        activeDetails += 1
        maxObservedConcurrency = Math.max(maxObservedConcurrency, activeDetails)
        await new Promise((resolve) => setTimeout(resolve, 10))
        activeDetails -= 1
        if (path.endsWith('/DEMO-2')) {
          throw new JiraApiError('Server error', 500)
        }
        const key = path.split('/').pop()!
        return {
          key,
          fields: {
            summary: { name: 'Summary', type: 'java.lang.String', value: `Title ${key}` }
          }
        }
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    const issues = await searchLegacyAlpha1Issues(
      { site: LEGACY_SITE, authorization: 'Basic xxx' },
      'filter = 20920',
      10
    )

    expect(issues.map((i) => ({ key: i.key, title: i.title }))).toEqual([
      { key: 'DEMO-1', title: 'Title DEMO-1' },
      { key: 'DEMO-2', title: 'DEMO-2' },
      { key: 'DEMO-3', title: 'Title DEMO-3' }
    ])
    expect(maxObservedConcurrency).toBeLessThanOrEqual(4)
    expect(detailUrls.every((u) => u.startsWith('/rest/api/2.0.alpha1/issue/'))).toBe(true)
  })

  it('aborts cleanly when signal is cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      searchLegacyAlpha1Issues(
        { site: LEGACY_SITE, authorization: 'Basic xxx' },
        'filter = 20920',
        10,
        controller.signal
      )
    ).rejects.toThrow(/aborted/i)
    expect(jiraRequest).not.toHaveBeenCalled()
  })

  it('reads legacy projects without requiring numeric IDs', async () => {
    jiraRequest.mockResolvedValue([
      { key: 'DEMO', name: 'Demo', roles: {}, self: 'http://jira.internal.example/project/DEMO' }
    ])
    const projects = await readLegacyAlpha1Projects({
      site: LEGACY_SITE,
      authorization: 'Basic xxx'
    })
    expect(projects).toEqual([
      {
        id: '',
        key: 'DEMO',
        name: 'Demo',
        siteId: LEGACY_SITE.id,
        siteName: LEGACY_SITE.displayName
      }
    ])
  })

  it('uses resolution JQL for legacy preset list and keeps modern Server POST search intact', async () => {
    getClients.mockResolvedValue([{ site: LEGACY_SITE, authorization: 'Basic xxx' }])
    jiraRequest.mockResolvedValue({ startAt: 0, maxResults: 20, total: 0, issues: [] })

    await listIssues('assigned', 10, LEGACY_SITE.id)
    expect(jiraRequest).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(
        '/rest/api/2.0.alpha1/search?jql=assignee+%3D+currentUser%28%29+AND+resolution+%3D+Unresolved'
      ),
      expect.anything()
    )

    vi.clearAllMocks()
    getClients.mockResolvedValue([{ site: MODERN_SERVER_SITE, authorization: 'Basic yyy' }])
    jiraRequest.mockImplementation(async (_entry, path: string) => {
      if (path.endsWith('/field')) {
        return []
      }
      return { isLast: true, issues: [{ id: '100', key: 'MOD-1', fields: { summary: 'Modern' } }] }
    })

    const modernIssues = await searchIssues('project = MOD', 10, MODERN_SERVER_SITE.id)
    expect(modernIssues.map((i) => i.key)).toEqual(['MOD-1'])
    expect(jiraRequest).toHaveBeenCalledWith(
      expect.anything(),
      '/rest/api/2/search',
      expect.objectContaining({ method: 'POST' })
    )
  })
})

describe('legacy alpha1 read-only enforcement', () => {
  it('blocks createIssue, updateIssue, and addIssueComment with zero network calls', async () => {
    getClients.mockResolvedValue([{ site: LEGACY_SITE, authorization: 'Basic xxx' }])

    const created = await createIssue({
      siteId: LEGACY_SITE.id,
      projectId: 'DEMO',
      issueTypeId: '1',
      title: 'Should fail'
    })
    const updated = await updateIssue('DEMO-1', { title: 'Nope' }, LEGACY_SITE.id)
    const commented = await addIssueComment('DEMO-1', 'Nope', LEGACY_SITE.id)

    expect(created.ok).toBe(false)
    expect(updated.ok).toBe(false)
    expect(commented.ok).toBe(false)
    expect(jiraRequest).not.toHaveBeenCalled()
  })

  it('short-circuits favourite filters without calling 404 endpoint', async () => {
    getClients.mockResolvedValue([{ site: LEGACY_SITE, authorization: 'Basic xxx' }])
    const favourites = await listFavouriteFilters(LEGACY_SITE.id)
    expect(favourites).toEqual({ filters: [], truncated: false })
    expect(jiraRequest).not.toHaveBeenCalled()
  })
})
