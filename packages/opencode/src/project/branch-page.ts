export * as BranchPage from "./branch-page"

// The web page of a branch on the forge a git remote URL points to. There is none for a remote with no page, such as a
// local path, and for an SSH host that looks like a name from ~/.ssh/config, given as `alias`: it says nothing about the web
// address. A forge this does not know by its host is taken for a self-hosted GitLab. The page is always http(s), and
// credentials in the remote URL never reach it.
export function find(remote: string, branch: string): { url?: string; alias?: string } {
  const url = remote.includes("://") && URL.canParse(remote) ? new URL(remote) : undefined
  if (url && !["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return {}
  // git@host:group/project.git; a single letter before the colon is a Windows drive.
  const scp = url ? undefined : /^(?:[^@/\\\s]+@)?([^@:/\\\s]{2,}):(.+)$/.exec(remote)
  const host = url?.hostname ?? scp?.[1]
  const path = repository(url ? url.pathname : (scp?.[2] ?? ""), url !== undefined)
  if (!host || !path) return {}
  const web = url?.protocol === "http:" || url?.protocol === "https:"
  if (!web && !PUBLIC_NAME.test(host)) return { alias: host }
  const name = branch.split("/").map(encodeURIComponent).join("/")
  // The port of an ssh remote is the ssh server's.
  return { url: `${web ? url.origin : `https://${host}`}/${path}${prefix(host)}${name}` }
}

// A rule of thumb: a name with a dot and a top-level domain, or an IP address, is taken for a host, so `work` and
// `github.com-work` count as aliases. An alias spelled like a host, such as `git.work`, cannot be told from one here.
const PUBLIC_NAME = /^[\p{L}\p{N}.-]+\.(?:\p{L}{2,}|xn--[a-z0-9-]+|\d{1,3})$/iu

// The repository's path with every part encoded, or undefined when a part cannot stand in a web address.
function repository(path: string, encoded: boolean) {
  const parts = path
    .replace(/^\/+/, "")
    .replace(/\/*$/, "")
    .replace(/\.git$/, "")
    .split("/")
  try {
    const names = encoded ? parts.map(decodeURIComponent) : parts
    if (names.some((name) => ["", ".", ".."].includes(name))) return
    return names.map(encodeURIComponent).join("/")
  } catch {
    // A stray % in a URL: not an address to guess at.
    return
  }
}

function prefix(host: string) {
  if (/(^|\.)github\./.test(host)) return "/tree/"
  if (host === "bitbucket.org") return "/branch/"
  if (/(^|\.)(codeberg|gitea|forgejo)\./.test(host)) return "/src/branch/"
  return "/-/tree/"
}
