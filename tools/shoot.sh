#!/bin/sh
# Capture the three dossier screenshots from a built out/ directory with headless Chrome.
# Usage: tools/shoot.sh <out-dir> <screenshots-dir>
# The views are addressed by the page's URL hash, so each capture is reproducible.
set -eu
OUT=$(cd "$1" && pwd)
DEST=$2
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
PAGE="file://$OUT/dashboard/index.html"
shot() {
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size=1440,900 --virtual-time-budget=4000 --screenshot="$DEST/$1" "$PAGE#$2" 2>/dev/null
}
mkdir -p "$DEST"
shot 1-board.png "tab=board"
shot 2-detail.png "p=gauntlet"
shot 3-filtered.png "seg=early&tvl=10000000&dir=up&sort=est"
shot 4-model.png "tab=model"
ls -l "$DEST"
