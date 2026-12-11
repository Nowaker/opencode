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
    "Fix <Button> focus ring",
    "Debugging <think> block stripping",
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

  // Tool calls and settings the tool-less title model wrote as text, saved as titles before.
  test.each([
    "<invoke_tool>",
    "</invoke_tool>",
    "<function_calls>",
    '<invoke_tool name="read">',
    "<reasoning_effort>5</reasoning_effort>",
    '<parameter name="path">report.md</parameter>',
    "</parameter></invoke_tool> </function_calls>",
    '<invoke_tool name="read"><parameter name="path">report.md</parameter></invoke_tool>',
    "<br/> <hr />",
    "**<invoke_tool>**",
    "Title: <function_calls>",
  ])("skips the markup-only line %p", (raw) => {
    expect(SessionTitle.clean(raw)).toBeUndefined()
    expect(SessionTitle.clean(`${raw}\nRepair the cache`)).toBe("Repair the cache")
  })
})

describe("SessionTitle.clean with the user's prompt", () => {
  const prompt = "Review the report in report.md\nand list its gaps."
  const head = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\nsession_id: ses_fixture\n[/vibeterm_metadata]"

  test.each([
    "<invoke_tool>",
    '<invoke_tool name="read">\n<parameter name="path">report.md</parameter>\n</invoke_tool>',
    "",
    "  \n \n",
    "**Title:**",
    "<think>the user wants a title</think>",
  ])("names the session from the prompt's first line when the answer is %p", (answer) => {
    expect(SessionTitle.clean(answer, prompt)).toBe("Review the report in report.md")
  })

  test("keeps a usable answer over the prompt", () => {
    expect(SessionTitle.clean("Title: Repair the cache", prompt)).toBe("Repair the cache")
  })

  test("skips the Vibeterm delivery head and the rule after it", () => {
    expect(SessionTitle.clean("<invoke_tool>", `${head}\n\n---\n\n${prompt}`)).toBe("Review the report in report.md")
    expect(SessionTitle.clean("<invoke_tool>", `${head}\n\n${head}\n\n---\n\n${prompt}`)).toBe(
      "Review the report in report.md",
    )
  })

  test("skips blank and markup-only prompt lines, strips a label and collapses whitespace", () => {
    expect(SessionTitle.clean("<invoke_tool>", "\n  \n<context>\n</context>\nTitle:   Fix\tthe   cache  ")).toBe(
      "Fix the cache",
    )
  })

  test("cuts a long prompt line to 100 characters", () => {
    expect(SessionTitle.clean("", "b".repeat(150))).toBe("b".repeat(97) + "...")
  })

  test.each(["", "  \n", `${head}\n\n---\n`, "<attachment/>"])("returns nothing when the prompt %p has no usable line either", (empty) => {
    expect(SessionTitle.clean("<invoke_tool>", empty)).toBeUndefined()
  })
})
