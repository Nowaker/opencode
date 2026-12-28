export * as BranchPage from "./branch-page"

// The web page of a branch on the forge a git remote URL points to, or undefined for a remote with no page, such as
// a local path. A forge this does not know by its host is taken for a self-hosted GitLab. Credentials in the remote
// URL never reach the page's.
export function url(remote: string, branch: string) {
  const repository = page(remote)
  if (!repository) return
  const name = branch.split("/").map(encodeURIComponent).join("/")
  return `${repository.origin}/${repository.path}${prefix(repository.host)}${name}`
}

function page(remote: string) {
  const url = remote.includes("://") && URL.canParse(remote) ? new URL(remote) : undefined
  if (url && !["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return
  const web = url?.protocol === "http:" || url?.protocol === "https:"
  // git@host:group/project.git; a single letter before the colon is a Windows drive.
  const scp = url ? undefined : /^(?:[^@/\\\s]+@)?([^:/\\\s]{2,}):(.+)$/.exec(remote)
  const host = url?.hostname ?? scp?.[1]
  const path = (url?.pathname ?? scp?.[2])?.replace(/^\/+/, "").replace(/\/*$/, "").replace(/\.git$/, "")
  if (!host || !path) return
  // The port of an ssh remote is the ssh server's.
  return { host, path, origin: web ? url.origin : `https://${host}` }
}

function prefix(host: string) {
  if (/(^|\.)github\./.test(host)) return "/tree/"
  if (host === "bitbucket.org") return "/branch/"
  if (/(^|\.)(codeberg|gitea|forgejo)\./.test(host)) return "/src/branch/"
  return "/-/tree/"
}
