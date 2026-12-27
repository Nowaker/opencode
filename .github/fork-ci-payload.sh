#!/usr/bin/env bash
# proof-wind-down.sh: shows that the new tests of feat/wind-down-word fail without the code they are for. Belongs to d35fb4a436 (test/wind-down-approved-action); its first two rules also to dafb114d17.
# Usage: proof-wind-down.sh [--check] [CHECKOUT]. CHECKOUT (default: the current directory) is a clean checkout of that commit with its
# dependencies installed and full history: older sources are read with git show. Every rule is taken out by itself, only the
# named tests run, and the sources are put back. One line per rule; the lines below it say which tests failed. With OUT set, the
# full output of every run goes there. Exit 0 only if everything went as expected. --check runs no test: it only looks whether
# every rule matches the source.
set -euo pipefail
check=(); [ "${1:-}" = --check ] && { check=(--check); shift; }
exec python3 -I - "$(cd "${1:-.}" && git rev-parse --show-toplevel)" wind ${check[@]+"${check[@]}"} <<'PROOF'
#!/usr/bin/env python3
"""usage: SCRIPT [CHECKOUT] [--check] [CASE...]"""
import os, re, subprocess, sys
S, T = 'packages/opencode/src/', 'packages/opencode/test/'
PROC, MSG, PLUG, PROMPT, WIND = (S + x for x in ('session/processor.ts', 'session/message-v2.ts', 'plugin/index.ts', 'session/prompt.ts', 'session/wind-down.ts'))
prompt = lambda *names: ('session/prompt.test.ts', '|'.join(names))
STOP, HOSTED, HALF, WRITE, HOOK, LATE, AGAIN = ('busy for longer than a Stop waits', 'is not sent again after', 'never finished sending when its step ends',
    'still being written', 'never finishes with a text', 'arrives while the step closes', 'repeated request is watched')
COMPACT = ('session/compaction.test.ts', 'refused in the middle of its text')
HISTORY = ('session/message-v2.test.ts', 'loses a call the model had not finished sending')
MERIDIAN = ('session/processor-meridian.test.ts', 'a refusal after a call only the provider ran|preserves proof of')
WHOLE = ('session/wind-down.test.ts', '')
ALL = [prompt(STOP, HOSTED, HALF, WRITE, HOOK, LATE, AGAIN), COMPACT, HISTORY, MERIDIAN]
# name: (changes, tests, must fail). A change is (file, [(old, new)...]), or (file, commit) for the file as it was there.
HANG = {
  'as committed': ([], ALL, False),
  'source of 52feff475b': ([(PROC, '52feff475b'), (MSG, '52feff475b')], [prompt(x) for x in (STOP, HOSTED, HALF, WRITE, HOOK, LATE)] + [HISTORY], True),
  'source of ee01c3eadd': ([(PROC, 'ee01c3eadd')], [COMPACT], True),
  'source of 88f37e7ab9': ([(PROC, '88f37e7ab9'), (PLUG, '88f37e7ab9')], [prompt(HOOK), prompt(LATE)], True),
  'results-written-one-by-one': ([(PROC, [("streamOver ? close(part).pipe(Effect.as(part)) : session.updatePart(part)", "session.updatePart(part)")])], [prompt(STOP)], True),
  'no-second-try-after-stop': ([(PROC, [("canceled ? attempt : attempt.pipe(", "attempt.pipe(")])], [prompt(STOP)], True),
  'hosted-call-repeats': ([(PROC, [("                  !hostedCalled &&\n", "")])], [prompt(HOSTED)], True),
  'hosted-call-refusal-parks': ([(PROC, [(" || (hostedCalled && !toolCalled)", "")])], [prompt(HOSTED), MERIDIAN], True),
  'latch-stays-open': ([(PROC, [("            callEnded.closeUnsafe()\n", "")])], [prompt(AGAIN)], True),
  'half-call-after-good-end': ([(MSG, [(" || parts.some(isHalfReceived)", "")])], [prompt(HALF), HISTORY], True),
  'half-call-sent': ([(MSG, [("parts.filter((part) => !isHalfReceived(part))", "parts")])], [prompt(HALF), HISTORY], True),
  'handling-is-silence': ([(PROC, [(" && !handling", "")])], [prompt(WRITE)], True),
  'silence-from-arrival': ([(PROC, [("        handling = true\n", "        handling = true\n        heardAt = clock.currentTimeMillisUnsafe()\n"),
      ("        // Only now is the next event asked for.\n        heardAt = clock.currentTimeMillisUnsafe()\n", "")])], [prompt(WRITE)], True),
  'closing-kept': ([(PROC, [("        closing.clear()\n", "")])], [COMPACT], True),
  'late-result-not-looked-at': ([(PROC, [("                if (followed.get(toolCallID)?.end) yield* storeEnd(toolCallID)\n", "")])], [prompt(LATE)], True),
  'hook-keeps-its-place': ([(PLUG, [("OwnerQuiescence.limitedHook(invoke, detail)", "OwnerQuiescence.promise(invoke)")])], [prompt(HOOK)], True),
  'hook-without-limit': ([(PROC, [("TEXT_HOOK_LIMIT_MS = 300_000", "TEXT_HOOK_LIMIT_MS = 86_400_000_000")])], [prompt(HOOK)], True),
}
WINDS = {
  'as committed': ([], [WHOLE], False),
  'send-now-refused-stays': ([(PROMPT, [("sendNow(sessionID, work, taken)).pipe(Effect.onError(() => taken))", "sendNow(sessionID, work, taken))")])], [WHOLE], True),
  'stop-not-noted': ([(WIND, [("      if (at === undefined || at === remembered.get(sessionID)?.last) followed(sessionID)\n", "")])], [WHOLE], True),
  'home-not-asked': ([(PROMPT, [("const session = yield* sessions.requireExecutionHome(sessionID).pipe(Effect.option)\n      const unchanged", "const session = yield* sessions.get(sessionID).pipe(Effect.option)\n      const unchanged")])], [WHOLE], True),
}
args = [a for a in sys.argv[1:] if a != '--check']; only_check = '--check' in sys.argv
if len(args) < 2 or args[1] not in ('hang', 'wind'): sys.exit(__doc__)
root, cases = os.path.abspath(args[0]), HANG if args[1] == 'hang' else WINDS
unknown = [c for c in args[2:] if c not in cases]
if unknown: sys.exit(f'unknown case: {unknown[0]}; there are: {", ".join(cases)}')
git = lambda *a: subprocess.run(['git', '-C', root, *a], check=True, capture_output=True, text=True).stdout
if git('status', '--porcelain'): sys.exit('NOT RUN: the checkout has changes')
def changed(changes):
    out = {}
    for path, what in changes:
        src = git('show', f'{"HEAD" if isinstance(what, list) else what}:{path}')
        for old, new in what if isinstance(what, list) else []:
            if src.count(old) != 1: sys.exit(f'NOT RUN: {path} has {src.count(old)} matches for {old[:70]!r}')
            src = src.replace(old, new)
        out[path] = src
    return out
sources = {name: changed(cases[name][0]) for name in cases}  # every rule has to match before anything runs
print(f'{args[1]} at {git("rev-parse", "--short=10", "HEAD").strip()}: {len(cases)} cases, all match', flush=True)
if only_check: sys.exit()
env = {k: v for k, v in os.environ.items() if not re.match(r'(VIBETERM|OPENCODE)_', k) and k not in ('TMUX', 'TMUX_PANE', 'FORCE_COLOR', 'GITHUB_ACTIONS')} | {'NO_COLOR': '1'}
def test(file, pattern):
    command = ['bun', 'test', '--timeout', '60000', 'test/' + file] + (['-t', pattern] if pattern else [])
    try: run = subprocess.run(command, cwd=f'{root}/packages/opencode', env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=600)
    except subprocess.TimeoutExpired: return None, None, [], 'no result within 10 minutes', ''
    count = lambda word: int((re.findall(rf'^ *(\d+) {word}$', run.stdout, re.M) or ['0'])[-1])
    failed = list(dict.fromkeys(re.findall(r'^\(fail\) (.*?)(?: \[[\d.]+ms\])?$', run.stdout, re.M)))
    # A file that does not even load fails too, and proves nothing.
    broken = '' if count('pass') + len(failed) else run.stdout[-1500:]
    return count('pass'), count('fail'), failed, broken, run.stdout
out = os.environ.get('OUT')
if out: os.makedirs(out, exist_ok=True)
bad = 0
for number, name in enumerate(cases):
    if args[2:] and name not in args[2:]: continue
    _, tests, must_fail = cases[name]
    notes, details = [], []
    try:
        for path, src in sources[name].items(): open(f'{root}/{path}', 'w').write(src)
        for index, (file, pattern) in enumerate(tests):
            passed, failures, failed, broken, log = test(file, pattern)
            if out: open(f'{out}/{args[1]}-{number:02d}-{index}-{name.replace(" ", "-")}.log', 'w').write(log)
            if broken: notes.append('NO RESULT')
            elif must_fail and not failed: notes.append('STILL GREEN')
            elif not must_fail and (failures or not passed): notes.append('RED')
            details.append(f'      {file} {pattern[:70]}: {passed} passed, {failures} failed')
            details += [f'        failed: {title[:200]}' for title in failed]
            if broken: details.append('        ' + broken.replace('\n', '\n        '))
    finally:
        for path in sources[name]: git('checkout', '-q', 'HEAD', '--', path)
    bad += bool(notes)
    label = 'as committed' if not number else f'rule {number} ({name})'
    print(f'{label}: {" and ".join(dict.fromkeys(notes)) or ("red as expected" if must_fail else "green as expected")}', *details, sep='\n', flush=True)
left = git('status', '--porcelain')
print(f'DONE: {bad} not as expected' + (f'; the checkout still has changes:\n{left}' if left else ''))
sys.exit(1 if bad else 0)
PROOF
