#!/bin/sh
# Boots the Worker locally. Needs DATABASE_URL in .dev.vars.
npx wrangler dev --port 8787 > /tmp/edgepress-dev.log 2>&1 &
pid=$!
out=""
for i in $(seq 30); do sleep 2; out=$(curl -sL -m 90 localhost:8787/wp-admin/install.php) && [ -n "$out" ] && break; done
kill $pid
echo "$out" | grep -q 'WordPress' && echo "OK: WordPress answers" || { tail -30 /tmp/edgepress-dev.log; exit 1; }
