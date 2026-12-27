#!/bin/bash
# Trial only: every call of git is written down with where it was made, then made as it was asked.
line="$PWD | ${GIT_DIR:-} | $*"; line=${line//$'\n'/ }; printf '%s\n' "${line:0:500}" >> /tmp/git-calls.log 2>/dev/null
exec -a git /usr/bin/realgit "$@"
