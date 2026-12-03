#!/bin/sh
# Creates your private OpsBeacon data repo from data-template/ and its labels.
# Needs the GitHub CLI (gh) signed in:  gh auth login
#
#   sh tools/setup-data-repo.sh hardwaremack-prog/opsbeacon-data
set -eu
REPO="${1:?usage: setup-data-repo.sh OWNER/NAME}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
command -v gh >/dev/null || { echo "Install the GitHub CLI first: https://cli.github.com" >&2; exit 1; }

echo "==> Creating private repo $REPO"
gh repo create "$REPO" --private --description "OpsBeacon tickets, devices and scripts (private)" >/dev/null

TMP="$(mktemp -d)"
cp -R "$HERE/data-template/." "$TMP/"
cd "$TMP"
git init -q -b main
git add -A
git -c user.name="OpsBeacon setup" -c user.email="opsbeacon@users.noreply.github.com" commit -q -m "Initialize OpsBeacon data repo"
git remote add origin "https://github.com/$REPO.git"
gh auth setup-git >/dev/null 2>&1 || true
git push -q -u origin main

echo "==> Creating labels"
label() { gh label create "$1" --repo "$REPO" --color "$2" --description "$3" --force >/dev/null; }
label "ob:ticket" 0f172a "OpsBeacon ticket"
label "priority:P1" ef4444 "Critical"; label "priority:P2" f97316 "High"
label "priority:P3" 3b82f6 "Medium";   label "priority:P4" 64748b "Low"
label "status:new" a78bfa "New";       label "status:in-progress" 2dd4bf "In progress"
label "status:waiting" f59e0b "Waiting on client/vendor"; label "status:resolved" 22c55e "Resolved"
for t in incident request problem change; do label "type:$t" 334155 "Ticket type"; done
label "type:alert" 7c3aed "Raised by the RMM monitor"
label "alert:cleared" 16a34a "Alert condition has cleared"
label "sla:breached" b91c1c "SLA target missed"

rm -rf "$TMP"
echo "==> Done: https://github.com/$REPO"
echo "Next: open the OpsBeacon console → Settings, enter $REPO and a fine-grained token"
echo "      (this repo only; Contents + Issues read/write)."
