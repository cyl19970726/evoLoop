npm run build:packages > /tmp/build.log 2>&1 || { tail -20 /tmp/build.log; exit 1; }
T=tests/integration/outside-watch.test.ts
npm run test:db -- --test-concurrency=1 $T tests/integration/session-stall-delivery.test.ts packages/adapter-postgres/test/decisions-for-me.test.ts || exit 1
cat > /tmp/swap.py <<'P'
import sys
p, a, b = sys.argv[1:4]; s = open(p, encoding="utf8").read()
if s.count(a) != 1: sys.exit(f"found {s.count(a)} times: {a}")
open(p, "w", encoding="utf8").write(s.replace(a, b))
P
red=0
bad() { # name from to [file]
  W=${4:-apps/coordinator/src/outside-schedules/watch.ts}
  python3 /tmp/swap.py $W "$2" "$3" || { red=1; return; }
  case $W in packages/*) npm run build:packages > /tmp/build.log 2>&1 || { tail -20 /tmp/build.log; red=1; };; esac
  if npm run test:db -- $T > /tmp/bad.log 2>&1; then echo "red: broken but green: $1"; red=1; else echo "== broken, caught: $1"; grep -m1 -E "^✖" /tmp/bad.log; fi
  git checkout -q -- $W
  case $W in packages/*) npm run build:packages > /tmp/build.log 2>&1 || { tail -20 /tmp/build.log; exit 1; };; esac
}
P=packages/adapter-postgres/src/outside-schedules.ts
bad "whatever it is" "if (!critical.has(item.id)) continue;" ""
bad "at once" ">= ALONE_MS" ">= 0"
bad "the hour begins anew" "{ kept, told }" "{ told }"
bad "what was seen long ago" "if (!last || now - last.at > NO_GAP_MS)" "if (!last)"
bad "a start forgets what the alerts say" "kept === undefined ? open.filter" "false ? open.filter"
bad "only the very first look asks the alerts" "kept === undefined ? open.filter" "!last ? open.filter"
bad "what this look wrote down is not known" "after.get(\`\${projectId} \${item.id}\`) ?? before" "before"
bad "a list in part is all of it" "return last.whole ? [] : undefined;" "return [];"
bad "a list that nobody can read clears it" "known ? [] : [...this" "true ? [] : [...this"
bad "off the list and still there" "known ? [] : [...this" "false ? [] : [...this"
bad "who was told is forgotten" "(kept && kept.since >= is.since ? kept.toldAt : null) ?? toldOf" "toldOf"
bad "told of another matter" " && foundAt(alert) >= since" ""
bad "found when it went wrong again" "CASE WHEN o.state='missed' AND excluded.state='failed' THEN o.found_at ELSE excluded.found_at END" "excluded.found_at" $P
bad "wrong for ever" "b.due_at>COALESCE(" "b.due_at IS NOT NULL OR b.due_at>COALESCE(" $P
bad "from before it was on the list" "AND b.found_at>=w.due_at " "" $P
exit $red
