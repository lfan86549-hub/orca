import type {
  JiraIssue,
  JiraPriority,
  JiraProject,
  JiraSite,
  JiraStatus,
  JiraUser
} from '../../shared/jira/jira-types'
import { avatarUrl, issueUrl, mapIssueType } from './jira-issue-mapping'
import {
  asFiniteNumber,
  asRecord,
  asString,
  asStringArray,
  type JiraRecord
} from './jira-record-pages'

export function isPlainObject(value: unknown): value is JiraRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Jira 4.4 alpha1 wraps direct `fields` members as `{ name, type, value? }`.
 * Unwrap only direct members of `fields` matching that wrapper; never recurse into business objects.
 */
export function unwrapLegacyAlpha1Fields(rawFields: unknown): JiraRecord {
  if (!isPlainObject(rawFields)) {
    return {}
  }
  const unwrapped: JiraRecord = {}
  for (const [fieldKey, fieldValue] of Object.entries(rawFields)) {
    if (
      isPlainObject(fieldValue) &&
      typeof fieldValue.name === 'string' &&
      typeof fieldValue.type === 'string'
    ) {
      unwrapped[fieldKey] = Object.hasOwn(fieldValue, 'value') ? fieldValue.value : undefined
    } else {
      unwrapped[fieldKey] = fieldValue
    }
  }
  return unwrapped
}

export function readLegacyAvatarUrl(record: JiraRecord): string | undefined {
  const direct = asString(record.avatarUrl)
  if (direct) {
    return direct
  }
  return avatarUrl(record.avatarUrls)
}

export function mapLegacyAlpha1User(value: unknown): JiraUser | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const accountId = asString(value.accountId) || asString(value.name) || asString(value.key)
  if (!accountId) {
    return undefined
  }
  return {
    accountId,
    displayName: asString(value.displayName) || accountId,
    email: typeof value.emailAddress === 'string' ? value.emailAddress : undefined,
    avatarUrl: readLegacyAvatarUrl(value)
  }
}

export function mapLegacyAlpha1Project(
  value: unknown,
  site?: JiraSite,
  fallbackKey = ''
): JiraProject {
  const project = asRecord(value)
  const key = asString(project.key) || fallbackKey
  return {
    id: asString(project.id),
    key,
    name: asString(project.name) || key,
    siteId: site?.id,
    siteName: site?.displayName
  }
}

export function mapLegacyAlpha1Priority(value: unknown): JiraPriority | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const id = asString(value.id)
  const name = asString(value.name)
  if (!id && !name) {
    return undefined
  }
  return {
    id,
    name: name || 'Priority',
    iconUrl: asString(value.iconUrl) || undefined
  }
}

export function mapLegacyAlpha1Status(value: unknown): JiraStatus {
  const status = asRecord(value)
  const category = asRecord(status.statusCategory)
  return {
    id: asString(status.id),
    name: asString(status.name, 'Unknown'),
    // Do not guess statusCategory when Jira 4.4 omits it.
    categoryKey: asString(category.key, 'undefined'),
    categoryName: asString(category.name, 'No Category'),
    colorName: asString(category.colorName) || undefined
  }
}

function mapLegacyParent(value: unknown): JiraIssue['parent'] {
  if (!isPlainObject(value)) {
    return undefined
  }
  const key = asString(value.key)
  if (!key) {
    return undefined
  }
  const fields = unwrapLegacyAlpha1Fields(value.fields)
  return {
    key,
    title: asString(fields.summary, key),
    issueTypeName: asString(asRecord(fields.issuetype).name) || undefined
  }
}

function projectKeyFromIssueKey(key: string): string {
  const dash = key.indexOf('-')
  return dash > 0 ? key.slice(0, dash) : ''
}

export function mapLegacyAlpha1Issue(site: JiraSite, raw: JiraRecord): JiraIssue {
  const key = asString(raw.key)
  const fields = unwrapLegacyAlpha1Fields(raw.fields)
  const fallbackProjectKey = projectKeyFromIssueKey(key)
  const rawDescription = fields.description
  const description =
    typeof rawDescription === 'string' && rawDescription ? rawDescription : undefined
  return {
    id: asString(raw.id, key),
    key,
    siteId: site.id,
    siteName: site.displayName,
    title: asString(fields.summary, key || 'Untitled issue'),
    description,
    url: issueUrl(site, key),
    project: mapLegacyAlpha1Project(fields.project, site, fallbackProjectKey),
    issueType: mapIssueType(fields.issuetype),
    status: mapLegacyAlpha1Status(fields.status),
    labels: asStringArray(fields.labels),
    assignee: mapLegacyAlpha1User(fields.assignee),
    reporter: mapLegacyAlpha1User(fields.reporter),
    priority: mapLegacyAlpha1Priority(fields.priority),
    parent: mapLegacyParent(fields.parent),
    originalEstimateSeconds: asFiniteNumber(fields.timeoriginalestimate) ?? undefined,
    remainingEstimateSeconds: asFiniteNumber(fields.timeestimate) ?? undefined,
    // Keep missing timestamps empty rather than fabricating the current wall-clock time.
    createdAt: asString(fields.created, ''),
    updatedAt: asString(fields.updated, '')
  }
}

export function buildFallbackLegacyIssue(site: JiraSite, key: string): JiraIssue {
  const projectKey = projectKeyFromIssueKey(key)
  return {
    id: key,
    key,
    siteId: site.id,
    siteName: site.displayName,
    title: key,
    url: issueUrl(site, key),
    project: {
      id: '',
      key: projectKey,
      name: projectKey,
      siteId: site.id,
      siteName: site.displayName
    },
    issueType: { id: '', name: 'Issue' },
    status: {
      id: '',
      name: 'Unknown',
      categoryKey: 'undefined',
      categoryName: 'No Category'
    },
    labels: [],
    createdAt: '',
    updatedAt: ''
  }
}
