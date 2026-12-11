import { describe, expect, test } from "bun:test"
import { SessionTitle } from "@/session/title"

describe("SessionTitle.clean", () => {
  // Answers saved verbatim by the title model before labels were stripped.
  test.each([
    ["Title: Cleaning up stale worktrees in projects", "Cleaning up stale worktrees in projects"],
    ["Title: SSH key cleanup for yakko and porky", "SSH key cleanup for yakko and porky"],
    [
      "Title: **WordPress one-click install copy/import and wp-config.php handoff**",
      "WordPress one-click install copy/import and wp-config.php handoff",
    ],
    [
      '**Title:** "Verifying Delete flow teardown migration in dh-panel"',
      "Verifying Delete flow teardown migration in dh-panel",
    ],
    [
      "**Title:** Find phpMyAdmin Singapore datacenter temporary fix code in DreamHost GitLab",
      "Find phpMyAdmin Singapore datacenter temporary fix code in DreamHost GitLab",
    ],
    [
      "**Title: Locate Freshworks Live Chat repository and investigate reported painpoint**",
      "Locate Freshworks Live Chat repository and investigate reported painpoint",
    ],
    ["Conversation title: **Reading NDN MR 21320 change history**", "Reading NDN MR 21320 change history"],
    [
      "Session title: Reducing AI output noise and stalled-thinking visibility",
      "Reducing AI output noise and stalled-thinking visibility",
    ],
    [
      "Generate Thread Title: Private git repo cloning to customer servers",
      "Private git repo cloning to customer servers",
    ],
    ["Generating a title: Review GitLab MR 4 for perplexity-mcp", "Review GitLab MR 4 for perplexity-mcp"],
    [
      'Review MR 61 title: "Review GitLab MR 61 in dreamhost-ai-configuration"',
      "Review GitLab MR 61 in dreamhost-ai-configuration",
    ],
  ])("strips the label from %p", (raw, expected) => {
    expect(SessionTitle.clean(raw)).toBe(expected)
  })

  test.each([
    ["title: lowercase label", "lowercase label"],
    ["TITLE: Shouting label", "Shouting label"],
    ["Thread title: Thread label", "Thread label"],
    ["**Title**: Bold word, bare colon", "Bold word, bare colon"],
    ["  **Title:**   Padded label  ", "Padded label"],
    ["Title: Title: Repeated label", "Repeated label"],
    ["Title: 'Single quoted'", "Single quoted"],
    ["Title: \u201cCurly quoted\u201d", "Curly quoted"],
    ['**"Bold and quoted"**', "Bold and quoted"],
  ])("strips the label shape %p", (raw, expected) => {
    expect(SessionTitle.clean(raw)).toBe(expected)
  })

  test.each([
    "Title bar layout fix",
    "Fix page title rendering",
    "HTML <title> tag audit",
    "Subtitle: sync offsets",
    "Portal: prompts view lags title rename",
    "Vibeterm Setup Doctor settings: checking title",
    "Title: Title bar layout fix",
    "Review MR 23450 from the title and URL. Title: MR 23450, ndn project",
    "**Bold** start, plain end",
    '"Quoted" start, plain end',
  ])("keeps %p", (raw) => {
    expect(SessionTitle.clean(raw)).toBe(raw.replace(/^Title: /, ""))
  })

  test.each(["Title:", "**Title:**", "Conversation title: **  **", 'Title: ""', "", "  \n \n"])(
    "returns nothing for the label-only answer %p",
    (raw) => {
      expect(SessionTitle.clean(raw)).toBeUndefined()
    },
  )

  test("takes the first line that names something after a label-only line", () => {
    expect(SessionTitle.clean("**Title:**\n\nRepair the cache\nmore notes")).toBe("Repair the cache")
  })

  test("drops reasoning before the answer", () => {
    expect(SessionTitle.clean("<think>the user wants a title</think>\nTitle: Repair the cache")).toBe(
      "Repair the cache",
    )
  })

  test("cuts a long title to 100 characters after stripping its label", () => {
    const long = "a".repeat(120)
    expect(SessionTitle.clean(`Title: ${long}`)).toBe("a".repeat(97) + "...")
  })
})
