import {
  normalizeJiraFavouriteFilters,
  type JiraFavouriteFilterList
} from '../../shared/jira/jira-favourite-filters'
import { JiraFavouriteFilterParams } from '../../shared/rpc-contract/jira/jira-favourite-filter-params'
import { isLegacyJiraAlpha1Site } from '../../shared/jira/jira-types'
import { apiBasePath, jiraRequest } from './authenticated-request'
import { getClients } from './client'
import { requireStrictJiraSite, withJiraDeadline } from './jira-read-failure'
import { acquire, release } from './request-queue'

export async function listFavouriteFilters(
  siteId: string,
  signal?: AbortSignal
): Promise<JiraFavouriteFilterList> {
  const selection = JiraFavouriteFilterParams.parse({ siteId }).siteId
  const entries = await getClients(selection)
  requireStrictJiraSite(entries, selection, true)
  const entry = entries[0]
  if (isLegacyJiraAlpha1Site(entry.site)) {
    return { filters: [], truncated: false }
  }
  return withJiraDeadline(signal, 25_000, async (deadlineSignal) => {
    await acquire(deadlineSignal)
    try {
      const value = await jiraRequest<unknown>(
        entry,
        `${apiBasePath(entry.site)}/filter/favourite?expand=jql`,
        { signal: deadlineSignal },
        2 * 1024 * 1024
      )
      return normalizeJiraFavouriteFilters(value, selection)
    } finally {
      release()
    }
  })
}
