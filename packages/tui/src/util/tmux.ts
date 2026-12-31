import { execFile } from "node:child_process"

/** Whether tmux draws this terminal. One started inside tmux, or another multiplexer, inherits TMUX but not its TERM. */
export function inTmux(env: NodeJS.ProcessEnv) {
  return !!env.TMUX && /^(tmux|screen)/.test(env.TERM ?? "") && !env.ZELLIJ && !env.STY
}

/** What tmux prints for `args`; undefined when it refuses, is missing or has not answered after `ms`. */
export function askTmux(env: NodeJS.ProcessEnv, args: string[], ms: number) {
  return new Promise<string | undefined>((resolve) => {
    // Nobody waits longer: the end of a killed program can be reported late.
    const timer = setTimeout(() => resolve(undefined), ms)
    execFile(env.VIBETERM_TMUX_BIN || "tmux", args, { env, timeout: ms, killSignal: "SIGKILL" }, (error, stdout) => {
      clearTimeout(timer)
      resolve(error ? undefined : stdout.trim())
    })
  })
}
