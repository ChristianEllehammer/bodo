#!/bin/sh
# Redraws the icons of each copy. Needs rsvg-convert and magick; the results are committed.
set -eu
cd "$(dirname "$0")"
for spec in dev:DEV:#B45309 uat:UAT:#6D28D9 production:PROD:#047857 preview:PR:#BE185D; do
  lane="${spec%%:*}"; rest="${spec#*:}"; label="${rest%%:*}"; color="${rest#*:}"
  mkdir -p "$lane"
  # Bodo's mark, smaller and higher, with the copy's name under it. Square: phones round it themselves.
  cat >"$lane/icon.svg" <<SVG
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="$color" />
  <g transform="translate(115 40) scale(0.55)">
    <g fill="none" stroke="#FFFFFF" stroke-width="50" stroke-linecap="round">
      <path d="M121 208H375" /><path d="M248 120V398" /><path d="M169 282L130 350" /><path d="M327 282L366 350" />
    </g>
    <g fill="#FFFFFF"><circle cx="336" cy="132" r="26" /><circle cx="398" cy="132" r="26" /></g>
  </g>
  <text x="256" y="398" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="bold" font-size="124" fill="#FFFFFF">$label</text>
</svg>
SVG
  cp "$lane/icon.svg" "$lane/favicon.svg"
  for out in apple-touch-icon:180 icon-192:192 icon-512:512 icon-maskable-512:512; do
    rsvg-convert -w "${out#*:}" -h "${out#*:}" "$lane/icon.svg" -o "$lane/${out%:*}.png"
  done
  magick "$lane/icon-192.png" -resize 32x32 "$lane/favicon.ico"
done
