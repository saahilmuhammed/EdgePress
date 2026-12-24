#!/bin/sh
# Boots the Worker locally and checks that PHP answers.
npx wrangler dev --port 8787 > /tmp/dev.log 2>&1 &
pid=$!
out=""
for i in $(seq 30); do sleep 2; out=$(curl -s -m 20 localhost:8787) && [ -n "$out" ] && break; done
kill $pid
echo "$out"
echo "$out" | grep -q '^PHP 8\.3' || { tail -30 /tmp/dev.log; exit 1; }
