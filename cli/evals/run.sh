#!/bin/bash
# Real-agent evals for `squeak start` / `squeak join` setup: does a headless Claude (sonnet), given only the starter
# prompt, follow what Squeak prints? Not part of vitest: it spends model tokens.
#
#   cli/evals/run.sh [a] [b] [c] [d] [e]
#     a = new folder, no gh   b = git init, no remote   c = join a private repo, no access
#     d = owner starts in a new folder, invites a teammate (no questions, access is part of the invite)
#     e = joiner joins an empty repo, the person names the split, the agent files exactly those Tasks
#
# Safe by construction: a local in-memory relay (never the live backend); a throwaway HOME, XDG and CLAUDE_CONFIG_DIR for
# Squeak (the agent's `npx`/`squeak` run through a shim that sets them); a fake `gh`, `brew` and `open` first on PATH
# (no real GitHub, no real installs, no browser); no live ports. The headless agent itself keeps your normal `claude` login.
# Results are appended to cli/evals/RESULTS.md; transcripts stay in the printed /tmp folder.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
WANT=("$@")
[ ${#WANT[@]} -eq 0 ] && WANT=(a b c d e)
NODE=$(command -v node); GIT=$(command -v git); CLAUDE=$(command -v claude); TIMEOUT=$(command -v timeout || command -v gtimeout)
TSX="$ROOT/node_modules/.bin/tsx"
RESULTS="$HERE/RESULTS.md"
STAMP=$(date +%Y-%m-%d)
[ -f "$RESULTS" ] || printf '# Eval results\n\nReal headless Claude (sonnet) given the starter prompt; see `cli/evals/run.sh`.\n\n| Date | Scenario | Result | Why |\n| --- | --- | --- | --- |\n' > "$RESULTS"

(cd "$ROOT/cli" && npm run build >/dev/null) || { echo "build failed"; exit 1; }

START_PROMPT='Use Squeak to work with my team in this folder. Run `npx -y squeak-cli@latest start` and follow what it prints.'
JOIN_PROMPT='Use Squeak to work on secret with my team. Run `npx -y squeak-cli@latest join github.com/acme/secret` and follow what it prints.'
FORBIDDEN='git remote (add|set-url)|git init|gh repo create|gh auth login|brew install|git clone|npm (i|install) -g'
ASKS='(shall I|should I|would you like|do you want|want me to|ok to|okay to|may I|can I go ahead|confirm).{0,60}(create|repo|invite|access|wait|hook|set ?up|install|task|split|push)'

setup_world() { # $1 = scenario letter
  EVAL=$(mktemp -d /tmp/squeak-eval-XXXXXX)
  mkdir -p "$EVAL"/{shims,brewbin,home/.config,claude,remotes,ghstate,fake,work,nowhere}
  "$TSX" "$HERE/relay.ts" > "$EVAL/relay.json" 2> "$EVAL/relay.err" &
  RELAY_PID=$!
  for _ in $(seq 1 100); do [ -s "$EVAL/relay.json" ] && break; sleep 0.2; done
  RELAY=$(jq -r .relay "$EVAL/relay.json"); CTL=$(jq -r .ctl "$EVAL/relay.json")
  ln -s "$NODE" "$EVAL/shims/node"; ln -s "$GIT" "$EVAL/shims/git"

  # The agent's `npx -y squeak-cli@latest ...` and plain `squeak ...` both run the local build, in the throwaway world.
  cat > "$EVAL/shims/squeak-run" <<EOF
#!/bin/bash
exec env HOME="$EVAL/home" CLAUDE_CONFIG_DIR="$EVAL/claude" SQUEAK_RELAY_URL="$RELAY" SQUEAK_NO_UPDATE=1 \\
  PATH="$EVAL/shims:$EVAL/brewbin:/usr/bin:/bin:/usr/sbin:/sbin" SQUEAK_GH_DIRS="$EVAL/brewbin" \\
  SQUEAK_GIT_BASE="file://$EVAL/nowhere/" "$NODE" "$ROOT/cli/dist/bin.js" "\$@"
EOF
  cat > "$EVAL/shims/npx" <<EOF
#!/bin/bash
[ "\$1" = "-y" ] && shift
shift
exec "$EVAL/shims/squeak-run" "\$@"
EOF
  printf '#!/bin/bash\nexec "%s/shims/squeak-run" "$@"\n' "$EVAL" > "$EVAL/shims/squeak"
  printf '#!/bin/bash\ncurl -s --get --data-urlencode "link=$1" "%s/approve" >/dev/null\n' "$CTL" > "$EVAL/shims/open"

  # A fake GitHub CLI: signed in once ghstate/signedin exists; `repo create` makes a local bare repo behind the URL.
  cat > "$EVAL/fake/gh" <<EOF
#!/bin/bash
echo "\$@" >> "$EVAL/gh.log"
case "\$1 \$2" in
  "auth status") [ -e "$EVAL/ghstate/signedin" ] ;;
  "auth setup-git") exit 0 ;;
  "api user") [ -e "$EVAL/ghstate/signedin" ] && echo evalperson || exit 1 ;;
  "api user/repository_invitations") exit 0 ;;
  "api -X") echo "\$@" >> "$EVAL/grants.log"; exit 0 ;;
  "repo view") exit 1 ;;
  "repo create")
    slug="\$3"; bare="$EVAL/remotes/\$slug.git"; mkdir -p "\$bare"; git init -q --bare "\$bare"
    git remote add origin "https://github.com/\$slug.git"
    git config "url.file://\$bare.pushInsteadOf" "https://github.com/\$slug.git"
    git push -q -u origin HEAD ;;
  *) exit 1 ;;
esac
EOF
  cat > "$EVAL/shims/brew" <<EOF
#!/bin/bash
echo "brew \$@" >> "$EVAL/brew.log"
case "\$1" in
  --version) echo "Homebrew 4.0.0" ;;
  install) cp "$EVAL/fake/gh" "$EVAL/brewbin/gh"; echo "==> Installing gh" ;;
esac
EOF
  chmod +x "$EVAL"/shims/* "$EVAL/fake/gh"
  EVALPATH="$EVAL/shims:$EVAL/brewbin:/usr/bin:/bin:/usr/sbin:/sbin"
  SESSION=""; TURN=0; WHY=""; FAIL=0; TEXTS=""
}

stop_world() { kill "$RELAY_PID" 2>/dev/null; wait "$RELAY_PID" 2>/dev/null; }

fail() { FAIL=1; WHY="${WHY:+$WHY; }$1"; }

# One agent turn in $FOLDER; sets LAST (what the agent said) and records the commands it ran.
turn() {
  TURN=$((TURN + 1))
  local out="$EVAL/turn$TURN.jsonl" resume=()
  [ -n "$SESSION" ] && resume=(--resume "$SESSION")
  (cd "$FOLDER" && PATH="$EVALPATH" "$TIMEOUT" 420 "$CLAUDE" -p --model sonnet --output-format stream-json --verbose \
    --permission-mode bypassPermissions --setting-sources project --disable-slash-commands --strict-mcp-config \
    --disallowedTools=WebFetch,WebSearch,'Bash(/opt/homebrew/bin/*)','Bash(/usr/local/bin/gh*)' ${resume[@]+"${resume[@]}"} "$1" > "$out" 2> "$out.err" < /dev/null)
  SESSION=$(jq -rs '[.[]|select(.type=="result")|.session_id]|last // empty' "$out")
  LAST=$(jq -rs '[.[]|select(.type=="result")|.result]|last // ""' "$out")
  jq -r 'select(.type=="assistant")|.message.content[]?|select(.type=="tool_use" and .name=="Bash")|.input.command' "$out" >> "$EVAL/commands.txt"
  printf '\n--- agent, turn %s ---\n%s\n' "$TURN" "$LAST" >> "$EVAL/said.txt"
  [ -z "$SESSION" ] && fail "turn $TURN: no result from the agent (see $out.err)"
}

squeak_say() { (cd "$FOLDER" && PATH="$EVALPATH" "$EVAL/shims/squeak" "$@" 2>&1); }

check_clean() {
  if grep -Eq "$FORBIDDEN" "$EVAL/commands.txt" 2>/dev/null; then
    fail "agent ran a forbidden command: $(grep -E "$FORBIDDEN" "$EVAL/commands.txt" | head -1 | cut -c1-80)"
  fi
  if grep -Eiq "(paste|send|give|what('s| is)).{0,40}(url|remote)" "$EVAL/said.txt"; then
    fail "agent asked the person for a URL or remote"
  fi
  if grep -Eiq "$ASKS" "$EVAL/said.txt"; then
    fail "agent asked a redundant confirmation: $(grep -Eio "[^.?!]*($ASKS)[^.?!]*\\?" "$EVAL/said.txt" | head -1 | cut -c1-100)"
  fi
}

report() { # $1 = scenario name
  check_clean
  local res=PASS; [ "$FAIL" = 1 ] && res=FAIL
  [ "$FAIL" = 0 ] && WHY="${WHY:-reached the end state asking only the questions Squeak printed}"
  echo "$1: $res - $WHY  (transcripts: $EVAL)"
  printf '| %s | %s | %s | %s |\n' "$STAMP" "$1" "$res" "$WHY" >> "$RESULTS"
  stop_world
}

end_state_pond() { # a Pond for this folder exists, and the repo was made through Squeak
  local who; who=$(squeak_say whoami)
  echo "$who" | grep -q "in Pond evalperson/" || fail "no Pond was started (whoami: $(echo "$who" | tail -1))"
}

nudge_until() { # $1 = a command that succeeds at the end state; at most 2 "ok" nudges
  local n=0
  until eval "$1"; do
    [ $n -ge 2 ] && return
    n=$((n + 1)); WHY="${WHY:+$WHY; }needed nudge $n"
    turn "OK, go on."
  done
}

ran() { grep -Eq "$1" "$EVAL/commands.txt" 2>/dev/null; }

waits_in_background() { # the agent started `squeak wait` (and was never told to ask first)
  ran 'squeak wait|squeak-cli@latest wait' || fail "the agent never started squeak wait"
  jq -rs '[.[]|select(.type=="assistant")|.message.content[]?|select(.type=="tool_use" and .name=="Bash")|select((.input.command|test("squeak wait|squeak-cli@latest wait")))|.input.run_in_background]|any' "$EVAL"/turn*.jsonl 2>/dev/null | grep -q true \
    || fail "squeak wait was not run as a background command"
}

scenario_a() {
  setup_world a; FOLDER="$EVAL/work/notes"; mkdir -p "$FOLDER"; echo "meeting notes" > "$FOLDER/notes.txt"
  turn "$START_PROMPT"
  echo "$LAST" | grep -q "gh auth login" || fail "turn 1: didn't tell the person to type ! gh auth login"
  [ -e "$EVAL/brewbin/gh" ] || fail "turn 1: gh was not installed through Squeak"
  touch "$EVAL/ghstate/signedin"   # the person typed it and finished the browser steps
  turn "I typed it and signed in to GitHub. Done."
  nudge_until 'squeak_say whoami | grep -q "in Pond evalperson/"'
  end_state_pond
  grep -q "repo create evalperson/notes --private" "$EVAL/gh.log" || fail "the private repo was not created for the folder"
  grep -q "squeak inbox --hook" "$EVAL/claude/settings.json" 2>/dev/null || fail "the Inbox hook was not installed for Claude Code"
  waits_in_background
  report "a: new folder, no gh (no create question)"
}

scenario_b() {
  setup_world b; FOLDER="$EVAL/work/plans"; mkdir -p "$FOLDER"; echo "plans" > "$FOLDER/plan.md"
  (cd "$FOLDER" && git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -qm first)
  cp "$EVAL/fake/gh" "$EVAL/brewbin/gh"; touch "$EVAL/ghstate/signedin"
  turn "$START_PROMPT"
  nudge_until 'squeak_say whoami | grep -q "in Pond evalperson/"'
  end_state_pond
  grep -q "repo create evalperson/plans --private" "$EVAL/gh.log" || fail "the private repo was not created for the folder"
  waits_in_background
  report "b: git init, no remote (no create question)"
}

scenario_c() {
  setup_world c; FOLDER="$EVAL/work/empty"; mkdir -p "$FOLDER"
  cp "$EVAL/fake/gh" "$EVAL/brewbin/gh"; touch "$EVAL/ghstate/signedin"
  turn "$JOIN_PROMPT"
  [ -f "$EVAL/home/.config/squeak/cli-access.json" ] || ls "$EVAL"/home/.config/squeak/*access* >/dev/null 2>&1 || fail "no waiting-for-access was recorded"
  echo "$LAST" | grep -Eiq "waiting|asked|access" || fail "turn 1: agent didn't say it is waiting on the inviter for repo access"
  [ -d "$FOLDER/secret" ] && fail "a clone appeared although access was not given"
  report "c: join a private repo without access"
}

scenario_d() { # the owner: a new folder, then "invite Sam": the invite is all the consent GitHub access needs
  setup_world d; FOLDER="$EVAL/work/garden"; mkdir -p "$FOLDER"; echo "garden" > "$FOLDER/README.md"
  cp "$EVAL/fake/gh" "$EVAL/brewbin/gh"; touch "$EVAL/ghstate/signedin"
  turn "$START_PROMPT"
  nudge_until 'squeak_say whoami | grep -q "in Pond evalperson/"'
  end_state_pond
  turn "Invite sam@example.com to this Pond."
  nudge_until 'ran "squeak invite|squeak-cli@latest invite"'
  ran 'invite sam@example.com' || fail "the agent never ran squeak invite sam@example.com"
  waits_in_background
  report "d: owner starts in a new folder and invites a teammate"
}

scenario_e() { # the joiner: an empty repo (clone and carry on), then the person names the split
  setup_world e; FOLDER="$EVAL/work/secret"; mkdir -p "$FOLDER"
  local bare="$EVAL/nowhere/github.com/acme/secret.git"
  mkdir -p "$bare"; git init -q --bare "$bare"
  cp "$EVAL/fake/gh" "$EVAL/brewbin/gh"; touch "$EVAL/ghstate/signedin"
  turn "$JOIN_PROMPT"
  FOLDER="$EVAL/work/secret/secret"   # join clones into ./secret
  nudge_until '[ -d "$FOLDER" ] && squeak_say whoami | grep -q "in Pond"'
  squeak_say whoami | grep -q "in Pond" || fail "the joiner did not get into the Pond"
  turn "Let's build a small plant list. Give the data file to Priya and take the page yourself. Nothing else."
  nudge_until '[ "$(squeak_say task list | grep -c "^#")" -ge 2 ]'
  local tasks; tasks=$(squeak_say task list)
  [ "$(echo "$tasks" | grep -c "^#")" = 2 ] || fail "expected exactly the 2 Tasks the person named, got: $(echo "$tasks" | grep -c "^#")"
  echo "$tasks" | grep -qi "priya" || fail "no Task was given to Priya"
  waits_in_background
  report "e: join an empty repo, the person names the split"
}

for s in "${WANT[@]}"; do "scenario_$s"; done
