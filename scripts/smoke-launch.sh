#!/usr/bin/env bash
# Read-only post-deploy check for the club launch settings. No sign-in, no writes.
set -u
site=${SITE:-https://collectivesocial.app}
auth=${AUTH:-https://auth.collectivesocial.app}
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
body() { curl -fsS --max-time 15 "$1"; }
status() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$1"; }

resource=$(body "$site/.well-known/oauth-protected-resource/mcp")
for s in collective:club:read collective:club:discussion:read collective:club:discussion:write \
  collective:club:suggestions:read collective:club:suggestions:write; do
  check "Worker MCP metadata offers $s" 'grep -q "\"$s\"" <<<"$resource"'
done
check "MCP without a token asks for auth (401)" '[ "$(status "$site/mcp")" = 401 ]'
check "Website home loads (200)" '[ "$(status "$site/")" = 200 ]'

check "Issuer OAuth metadata (200)" '[ "$(status "$auth/.well-known/oauth-authorization-server")" = 200 ]'
mcp_client=$(body "$auth/atproto/client.json")
check "MCP PDS client can write discussion responses" 'grep -q "group.response&action=create" <<<"$mcp_client"'
check "MCP PDS client can create suggestions" 'grep -q "group.suggestion&action=create" <<<"$mcp_client"'
check "MCP PDS client can delete suggestions" 'grep -q "group.suggestion&action=delete" <<<"$mcp_client"'
browser_client=$(body "$auth/browser/atproto/client.json")
check "Browser base client requests no Space scopes" '! grep -q "space:" <<<"$browser_client"'
check "Browser base client requests BookHive create/update only" 'grep -q "repo:buzz.bookhive.book?action=create&action=update[ \"]" <<<"$browser_client" && [ "$(grep -o "repo:[^ \"]*" <<<"$browser_client")" = "repo:buzz.bookhive.book?action=create&action=update" ]'
# Club writes ask per group, on first write, through their own client.
consent_client=$(body "$auth/browser/space-consent/client.json")
space="space:app.collectivesocial.group.space?authority=did%3Aplc%3Abnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app.collectivesocial.group"
for want in response\&action=create progress\&action=create suggestion\&action=create suggestion\&action=delete; do
  check "Club-write client requests ${want//\\/}" 'grep -qF "$space.${want//\\/}" <<<"$consent_client"'
done
check "Club-write client requests exactly those four Space scopes" '[ "$(grep -o "space:[^ \"]*" <<<"$consent_client" | wc -l | tr -d " ")" = 4 ]'
check "Club-write client calls back exactly to the website" 'grep -qF "\"redirect_uris\":[\"$site/browser/space-consent/callback\"]" <<<"$consent_client"'
check "Discussion Space setup client exists (200)" '[ "$(status "$auth/browser/club-space/discussion/client.json")" = 200 ]'

[ $fail = 0 ] && echo "All checks passed." || { echo "Some checks failed."; exit 1; }
