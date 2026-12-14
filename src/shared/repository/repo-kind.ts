import type { Repo } from './repo-types'

export function getRepoKind(repo: Pick<Repo, 'kind'>): 'git' | 'folder' {
  return repo.kind === 'folder' ? 'folder' : 'git'
}

export function isFolderRepo(repo: Pick<Repo, 'kind'>): boolean {
  return getRepoKind(repo) === 'folder'
}

export function isGitRepoKind(repo: Pick<Repo, 'kind'>): boolean {
  return getRepoKind(repo) === 'git'
}

export function isSvnRepo(repo: Pick<Repo, 'vcsKind'>): boolean {
  return repo.vcsKind === 'svn'
}

export function supportsSourceControl(repo: Pick<Repo, 'kind' | 'vcsKind'>): boolean {
  return isGitRepoKind(repo) || isSvnRepo(repo)
}

export function getRepoKindLabel(repo: Pick<Repo, 'kind' | 'vcsKind'>): string {
  if (isSvnRepo(repo)) {
    return 'SVN'
  }
  return isFolderRepo(repo) ? 'Folder' : 'Git'
}
