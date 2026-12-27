npm run build:packages > /tmp/build.log 2>&1 || { tail -20 /tmp/build.log; exit 1; }
T=tests/integration/outside-watch.test.ts
cat > /tmp/swap.py <<'P'
import sys
p, a, b = sys.argv[1:4]; s = open(p, encoding="utf8").read()
if s.count(a) != 1: sys.exit(f"found {s.count(a)} times: {a}")
open(p, "w", encoding="utf8").write(s.replace(a, b))
P
red=0
bad() { # name file from to
  python3 /tmp/swap.py "$2" "$3" "$4" || { red=1; return; }
  case $2 in packages/*) npm run build:packages > /tmp/build.log 2>&1 || { tail -5 /tmp/build.log; echo "red: $1 did not build"; red=1; } ;; esac
  if npm run test:db -- $T > /tmp/bad.log 2>&1; then echo "red: broken but green: $1"; red=1; else echo "== broken, caught: $1"; grep -m2 -E "^✖" /tmp/bad.log; fi
  git checkout -q -- "$2"
}
W=apps/coordinator/src/outside-schedules/watch.ts; V=apps/coordinator/src/outside-schedules/service.ts; A=packages/adapter-postgres/src/outside-schedules.ts; P=apps/coordinator/src/ops-alerts/pump.ts
bad "told of a project that has nothing there" $W "if (!items.length && (whole(found) || !await outsideIsWatched(pool, projectId)))" "if (!items.length && whole(found))"
bad "a list half written is told at once" $W "now - blind.since >= BLIND_MS; };" "true; };"
bad "off the list and still looked at" $W "await unwatchOutside(pool, projectId, ids); this.on" "this.on"
bad "a mistake settles it" $W "if (whole(found)) for (const alert of ofOne)" "for (const alert of ofOne)"
bad "over when one of them is seen" $W "here.some(({ source }) => source !== null)" "here.every(({ source }) => source !== null)"
bad "over when the list makes no sense" $W "|| here.length < ids.length && !whole(found))" ")"
bad "told although it is told already" $W "for (const id of ids) told.add(id); continue; }" "continue; }"
bad "one alert for each" $W 'one.source === source && !told' 'one.unseen && one.source === source && !told'
bad "a miss and out of sight, both told" $W "told = new Set(ofOne.map(alert => alert.subject));" "told = new Set<string>();"
bad "a restart ends it" $W "if (before && said?.bad === null && ranSince" "if (before && said?.bad !== \"missed\" && ranSince"
bad "the file is named" $W 'createHash("sha256").update(source).digest("hex").slice(0, 16)' 'source'
bad "each timer alone when none answers" $V 'sources.set(id, "launchd");' 'sources.set(id, source);'
bad "one that is not there is the timers" $V 'if (!answered.size && new Set' 'if (new Set'
exit $red
