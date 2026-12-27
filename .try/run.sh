npm run build:packages > /tmp/build.log 2>&1 || { tail -20 /tmp/build.log; exit 1; }
T=tests/integration/outside-watch.test.ts
cat > /tmp/swap.py <<'P'
import sys
p, a, b = sys.argv[1:4]; s = open(p, encoding="utf8").read()
if s.count(a) != 1: sys.exit(f"found {s.count(a)} times: {a}")
open(p, "w", encoding="utf8").write(s.replace(a, b))
P
npm run test:db -- $T || exit 1
red=0
bad() { # name file from to
  python3 /tmp/swap.py "$2" "$3" "$4" || { red=1; return; }
  case $2 in packages/*) npm run build:packages > /tmp/build.log 2>&1 || { tail -5 /tmp/build.log; echo "red: $1 did not build"; red=1; } ;; esac
  if npm run test:db -- $T > /tmp/bad.log 2>&1; then echo "red: broken but green: $1"; red=1; else echo "== broken, caught: $1"; grep -m2 -E "^✖" /tmp/bad.log; fi
  git checkout -q -- "$2"
  case $2 in packages/*) npm run build:packages > /tmp/build.log 2>&1 || { echo "red: could not be built again"; exit 1; } ;; esac
}
W=apps/coordinator/src/outside-schedules/watch.ts; V=apps/coordinator/src/outside-schedules/service.ts; A=packages/adapter-postgres/src/outside-schedules.ts; P=apps/coordinator/src/ops-alerts/pump.ts
bad "a miss again after it ran" $A "AND excluded.state<>'missed'" ""
bad "forgotten with its runs" $A "WHERE project_id=\$1 AND state='watched' AND schedule_id<>ALL" "WHERE project_id=\$1 AND schedule_id<>ALL"
bad "written where nothing may be" $P "if (this.deps.outside && this.deps.canWrite())" "if (this.deps.outside)"
bad "over although it did not run again" $W " && ranSince(item, before.details as OutsideAlertDetails)" ""
bad "what it last did is not kept" $W "lastRunAt: item.atUtc, " ""
bad "gone for a moment is gone" $W 'list === "none" && !gone ? "unreadable" : list' 'list'
bad "never gone" $W 'list === "none" && !gone ? "unreadable" : list' 'list === "none" ? "unreadable" : list'
bad "names one that is off the list" $W ", here.length ? { titles: here.map(({ item }) => item.title) } : undefined" ""
bad "looked at from this very moment" $W "new Date(now - 1).toISOString()" "new Date(now).toISOString()"
bad "times settled by any new list" $W "whole(found) && times.every(found.settled)" "whole(found)"
bad "settled although nobody can read the bell" $V "certain && !called.has(key)" "!called.has(key)"
bad "settled only by the list" $V "certain && !called.has(key)" "false"
bad "settled while it is still called" $V "certain && !called.has(key)" "certain"
bad "not settled by the list" $V "bells.some(bell => bell.listed(key)) || " ""
bad "what is called later is not told" $W "found.notListed.filter(time => !named.has(time))" "(named.size ? [] : found.notListed)"
bad "told again" $W "found.notListed.filter(time => !named.has(time))" "found.notListed"
bad "silence is news" $W "silent: silent.has(item.id)" "silent: false"
bad "missed at a time that the list did not say" $W "{ ...before, listedAt, silent" "{ ...before, silent"
exit $red
