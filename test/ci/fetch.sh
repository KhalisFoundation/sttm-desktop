#!/usr/bin/env bash
# What the checks in this folder need besides the code and the speech models (fetch_models.py).
#
#   test/ci/fetch.sh database <dir>   the Gurbani database, as the app downloads it, into a user data folder
#   test/ci/fetch.sh clip <name>      the recording of test/ci/clips/<name>.json, to .ci/<name>.wav
#
# The recordings are not to be shared outside Khalis Foundation: `clip` needs VF_HF_TOKEN, and they must
# never be put in the Actions cache or an artifact, which anybody can read from a fork's pull request.
set -euo pipefail
cd "$(dirname "$0")/../.."

sum() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

case "${1:-}" in
  database)
    dir=$2
    base=https://banidb.blob.core.windows.net/database/sttmdesktop-evergreen-v2
    mkdir -p "$dir"
    if [ ! -f "$dir/sttmdesktop-evergreen-v2.realm" ]; then
      curl -fsSL --retry 3 -o "$dir/db.zip" "$base.zip"
      unzip -qo "$dir/db.zip" -d "$dir"
      rm "$dir/db.zip"
    fi
    # The app compares this with the server at each start: the same means nothing to download.
    curl -fsSL --retry 3 "$base.md5" |
      node -e 'const md5 = require("fs").readFileSync(0, "utf8"); process.stdout.write(JSON.stringify({ curDBHash: md5 }))' \
        > "$dir/user-preferences.json"
    ;;
  clip)
    mkdir -p .ci
    # the recording, and the one played after it if its key names one
    for name in "$2" $(node -p "(require('./test/ci/clips/$2.json').then || { clip: '' }).clip"); do
      read -r url want < <(node -p "const c = require('./test/ci/clips/$name.json'); c.audio + ' ' + c.sha256")
      file=.ci/$name.wav
      if [ ! -f "$file" ]; then
        curl -fsSL --retry 3 -H "Authorization: Bearer ${VF_HF_TOKEN:?needed for the recordings}" -o "$file" "$url"
      fi
      test "$(sum "$file")" = "$want"
    done
    ;;
  *) echo "see the top of test/ci/fetch.sh"; exit 2 ;;
esac
