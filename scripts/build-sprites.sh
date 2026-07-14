#!/usr/bin/env bash
# Regenerate src/sprites.ts from sprites/*.png.
#
# The PNGs are inlined as base64 data URIs because a Chronicle plugin cannot
# serve static assets: the server compiles src/ and hands the app one JS module,
# nothing else. An <img src="/plugins/chibi/Idle.png"> only resolves if the HOST
# ships that file — the coupling this plugin exists to avoid.
#
# Frame counts are baked into the CSS keyframes in src/index.tsx. If you swap a
# sheet for one with a different frame count, update the steps() and the end
# background-position there too, or the animation will tear.
set -euo pipefail
cd "$(dirname "$0")/.."

{
  echo "// GENERATED — do not edit. Run \`./scripts/build-sprites.sh\` after changing sprites/*.png."
  echo "//"
  echo "// The sprite sheets are inlined as data URIs on purpose. A Chronicle plugin is"
  echo "// compiled from source by the server and evaluated in the browser; it has no way"
  echo "// to serve static files of its own. Referencing '/plugins/chibi/Idle.png' would"
  echo "// only work on a server that happened to ship those PNGs in its public/ dir —"
  echo "// which is exactly the coupling this plugin was extracted to remove."
  echo
  for f in sprites/*.png; do
    n=$(basename "$f" .png | tr '[:lower:]' '[:upper:]')
    printf "export const %s = 'data:image/png;base64,%s';\n\n" "$n" "$(base64 -w0 "$f")"
  done
} > src/sprites.ts

echo "wrote src/sprites.ts ($(wc -c < src/sprites.ts) bytes)"
