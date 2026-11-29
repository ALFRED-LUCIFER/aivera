#!/usr/bin/env bash
# Applies Credalent's Company branding to an Entra External ID tenant through Microsoft Graph (owner runs it:
# tenant settings are the owner's, CLAUDE.md). Safe to re-run: every call sets the same values.
#   az login --tenant <tenant-id> --allow-no-subscriptions   # as an Organizational Branding Administrator
#   bash infra/scripts/entra-branding/apply.sh <tenant-id>
# Runbook: docs/runbooks/recruiter-sign-in.md, "Company branding".
set -euo pipefail

tenant="${1:?usage: apply.sh <tenant-id>}"
here="$(cd "$(dirname "$0")" && pwd)"
api="https://graph.microsoft.com/v1.0/organization/$tenant/branding"
# Language-file keys Microsoft does not document (from a Microsoft Q&A answer): check the page after a run.
# SignIn_Description replaces "Sign in to access <app name>" under the title with the SignIn artboard's lead line.
strings_ours='{
  "SignIn_InvalidEmailOrPassword_Error": "That email and password do not match.",
  "SignIn_Description": "Welcome back. Pick up where your roles left off."
}'

# Tools and Entra's limits (Graph organizationalBranding): check before touching the tenant.
command -v az >/dev/null && command -v jq >/dev/null || { echo 'apply.sh needs az and jq.' >&2; exit 1; }
size() { wc -c <"$here/$1" | tr -d ' '; }
over() { echo "$1 is $(size "$1") bytes; Entra allows $2." >&2; exit 1; }
[ "$(size assets/square-logo.png)" -le 10240 ] || over assets/square-logo.png 10240
[ "$(size assets/banner-logo.png)" -le 10240 ] || over assets/banner-logo.png 10240
[ "$(size assets/background.png)" -le 307200 ] || over assets/background.png 307200
[ "$(size branding.css)" -le 25600 ] || over branding.css 25600

token="$(az account get-access-token --tenant "$tenant" --resource-type ms-graph --query accessToken -o tsv)"
graph() { # graph <method> <url> [curl args]: fails on any non-2xx and prints Graph's error body
  curl -sS --fail-with-body -X "$1" -H "Authorization: Bearer $token" -H 'Accept-Language: 0' "$2" "${@:3}"
}

# A tenant with no default branding answers 404; creating any localization creates the default too.
status_code="$(curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" -H 'Accept-Language: 0' "$api")"
case "$status_code" in
  200) ;;
  404)
    echo 'Create the default branding'
    # Shaped like Microsoft's example: no Accept-Language, and a property beside the id (an id alone answered 400).
    curl -sS --fail-with-body -X POST -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
      -d '{"id":"en-US","backgroundColor":"#1B1720"}' "$api/localizations" >&2
    echo >&2
    # The default appears after the create, not always at once; deleting en-US straight after removed both (29 Nov 2026).
    # shortcut: the en-US localization stays, empty, so en-US browsers rely on Entra falling back to the default
    # property by property; delete it in the portal if they show Microsoft's look.
    for _ in $(seq 12); do
      [ "$(curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" -H 'Accept-Language: 0' "$api")" = 200 ] && break
      sleep 5
    done
    [ "$(curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" -H 'Accept-Language: 0' "$api")" = 200 ] || {
      echo 'No default branding after 60 s. Portal: Company branding > Default sign-in experience > Edit > Save, then re-run.' >&2
      exit 1
    }
    ;;
  *) echo "GET branding answered $status_code: is az signed in to $tenant with a branding admin role?" >&2; exit 1 ;;
esac

echo 'Text and layout'
graph PATCH "$api" -H 'Content-Type: application/json' -d @- <<'JSON'
{
  "backgroundColor": "#1B1720",
  "signInPageText": null,
  "usernameHintText": "you@company.com",
  "loginPageLayoutConfiguration": { "layoutTemplateType": "verticalSplit", "isHeaderShown": false, "isFooterShown": true }
}
JSON

for pair in bannerLogo:assets/banner-logo.png squareLogo:assets/square-logo.png favicon:assets/favicon.png \
  backgroundImage:assets/background.png customCSS:branding.css; do
  prop="${pair%%:*}" file="${pair#*:}"
  type='image/png'; [ "$prop" = customCSS ] && type='text/css'
  echo "Upload $prop"
  graph PUT "$api/localizations/0/$prop" -H "Content-Type: $type" --data-binary "@$here/$file"
done

# Our strings live in the user flow's language file (contentCustomization.attributeCollection). Replace only our
# keys and keep every other string. Graph returns the strings as a file on its CDN (the inline list comes back
# empty, 29 Nov 2026), so read that file; read-only *RelativeUrl fields are not sent back.
echo "Language strings: $(echo "$strings_ours" | jq -r 'keys | join(", ")')"
branding="$(graph GET "$api?\$select=cdnList,contentCustomization")"
file_url="$(echo "$branding" | jq -r 'if .contentCustomization.attributeCollectionRelativeUrl then "https://\(.cdnList[0])/\(.contentCustomization.attributeCollectionRelativeUrl)" else empty end')"
strings='[]'; [ -n "$file_url" ] && strings="$(curl -sS --fail-with-body "$file_url")"
echo "$branding" | jq --argjson s "$strings" --argjson o "$strings_ours" \
  '.contentCustomization // {} | with_entries(select(.key | endswith("RelativeUrl") | not)) |
   {contentCustomization: (. + {attributeCollection: (($s | map(select(.key as $k | $o | has($k) | not))) + ($o | to_entries | map({key, value})))})}' |
  graph PATCH "$api" -H 'Content-Type: application/json' -d @-

echo 'Now set:'
graph GET "$api?\$select=backgroundColor,signInPageText,usernameHintText,loginPageLayoutConfiguration,contentCustomization" |
  jq 'del(.["@odata.context"])'
