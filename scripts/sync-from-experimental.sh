#!/usr/bin/env bash
# Bring experimental-release fixes into the STTM Data build (data-release) without bringing
# Voice Autopilot back. Merges upstream experimental-release, then removes any Autopilot file the
# merge restored or added. Files both branches changed may still need a hand merge.
set -euo pipefail
REMOTE="${1:-upstream}"
git fetch "$REMOTE" experimental-release
git merge --no-commit --no-ff "$REMOTE/experimental-release" || true

# Autopilot paths: everything under voice-follow except the shared upload config and log helper.
AUTOPILOT=$(git ls-files -- www/main/addons/voice-follow test/voice-follow research 'scripts/sound-guide-panel*' \
  www/assets/docs www/src/scss/_voice-follow.scss packaging/after-pack-vc-runtime.js |
  grep -v -E '^www/main/addons/voice-follow/shadow/(config|diag)\.js$' | sort -u || true)
if [ -n "$AUTOPILOT" ]; then echo "$AUTOPILOT" | xargs git rm -q -f --; fi

if grep -q "onnxruntime\|model.int8.onnx\|Speech model" package.json packaging/electron-builder.macArm.yml .github/workflows/*.yml; then
  echo "NOTE: the merge brought back the speech engine/model in package.json, macArm.yml or a workflow; remove it before committing."
fi
if git status --short | grep -E '^(UU|AA|DU|UD) '; then
  echo "Resolve the conflicts above, then: npm run build:local && npm test && git commit"
else
  echo "Clean. Check, then: git commit"
fi
