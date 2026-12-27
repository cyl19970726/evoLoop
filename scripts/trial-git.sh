#!/bin/bash
# Trial only: every call of git is written down with where it was made, then made as it was asked.
{ printf '%s | %s |' "$PWD" "${GIT_DIR:-}"; printf ' %s' "${@//$'\n'/ }" | cut -c1-400 | tr -d '\n'; echo; } >> /tmp/git-calls.log 2>/dev/null
exec -a git /usr/bin/realgit "$@"
