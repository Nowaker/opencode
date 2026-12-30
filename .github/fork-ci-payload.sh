#!/bin/bash
# Which exit of submit() leaves a --prompt unsent: startup-title.test.ts under load, every early return noted. ses_d68025cadffe, Dec 30.
set -uo pipefail
export DIAG=$OUT/exits.log; : > "$DIAG"
python3 - <<'EOF'
import re
note='require("node:fs").appendFileSync(process.env.DIAG ?? "/dev/null", `${process.pid} ${Date.now()} %s\\n`)'
p='packages/tui/src/component/prompt/index.tsx'
L=open(p).read().split('\n')
a=next(i for i,l in enumerate(L) if 'async function submit(options: PromptSubmission' in l)
b=next(i for i,l in enumerate(L) if i>a and 'const messageID = retry?.messageID' in l)
for i in range(a,b):
    L[i]=re.sub(r'return (false|true)\b',lambda m:'return (%s, %s)'%(note%('exit line %d: %s'%(i+1,re.sub(r'[`$\\{}]','',L[i].strip())[:90])),m[1]),L[i])
L[a+0]+='\n    '+note%'submit called: input=${JSON.stringify(store.prompt.input)} plain=${JSON.stringify(input?.plainText)} destroyed=${input?.isDestroyed} popup=${auto()?.visible} disabled=${disabled()} agent=${local.agent.current()?.name}'
open(p,'w').write('\n'.join(L))
p='packages/tui/src/routes/home.tsx'
s=open(p).read()
s=s.replace('    const r = ref()\n    if (sent) return\n','    const r = ref()\n    '+note%'home effect: sent=${sent} ref=${!!r} sync=${sync.ready} model=${local.model.ready} input=${JSON.stringify(r?.current.input)}'+'\n    if (sent) return\n')
s=s.replace('  const bind = (r: PromptRef | undefined) => {\n','  const bind = (r: PromptRef | undefined) => {\n    '+note%'bind: ref=${!!r} once=${once}'+'\n')
open(p,'w').write(s)
EOF
sed -i 's/"30 seconds"/"100 seconds"/; s/^    90_000,/    400_000,/' packages/opencode/test/cli/tui/startup-title.test.ts
git diff --stat
cores=$(nproc)
for round in $(seq 1 16); do
  load=$(( cores + round % 4 * cores / 2 + 1 ))
  pids=(); for _ in $(seq 1 $load); do (while :; do :; done) & pids+=($!); done
  echo "== round $round load $load" >> "$DIAG"
  rc=0; (cd packages/opencode && timeout 420 bun test --timeout 400000 ./test/cli/tui/startup-title.test.ts) > "$OUT/round-$round.log" 2>&1 || rc=$?
  for p in "${pids[@]:-}"; do [[ -n $p ]] && kill "$p" 2>/dev/null; done; wait 2>/dev/null
  echo "round $round load $load exit=$rc $(grep -aoE 'TUI did not render [^:]*' "$OUT/round-$round.log" | head -1)"
  if (( rc )); then
    echo "-- exits of this round"; awk -v r="== round $round " 'index($0,"== round "){f=index($0,r)==1} f' "$DIAG" | cut -c1-260 | tail -40
    echo "-- screen"; grep -a 'TUI did not render' "$OUT/round-$round.log" | head -1 | tail -c 2500 | sed -E 's/\\u001b\[[0-9;?]*[A-Za-z]/ /g' | tr -s ' ' | cut -c1-1500
  fi
done
