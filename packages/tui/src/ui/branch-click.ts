import { openUrl } from "@opencode-ai/core/open"
import type { MouseEvent } from "@opentui/core"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { TuiConfig } from "../config"
import { errorMessage } from "../util/error"
import { logicalText } from "./text-click"

// A click on the branch of a drawn "directory:branch" opens the branch on GitLab, GitHub or wherever its remote is.
// Returns whether the click was on the branch, so the rest of the text keeps its own click. Without tui.json's
// path_display.open_branch the branch is part of the rest.
export function branchClick(
  api: TuiPluginApi,
  config: Pick<TuiConfig.Info, "path_display">,
  event: MouseEvent,
  shown: { directory: string; branch?: string },
) {
  if (!config.path_display?.open_branch || !shown.branch) return false
  const at = logicalText(event.target, event)
  if (!at || at.column <= Bun.stringWidth(shown.directory)) return false
  void open(api, shown.branch).catch((error) =>
    api.ui.toast({ message: `Could not open ${shown.branch}: ${errorMessage(error)}`, variant: "error" }),
  )
  return true
}

async function open(api: TuiPluginApi, branch: string) {
  const page = (await api.client.vcs.branchPage(undefined, { throwOnError: true })).data
  if (page?.url) return openUrl(page.url)
  api.ui.toast({
    message: page?.remote ? `${page.remote} has no page for ${branch}. Is it pushed?` : `${branch} has no remote`,
    variant: "info",
  })
}
