#!/bin/sh
# The pictures in .. : the face from ../face by Chrome, then Blender. About two minutes on a Mac's GPU.
set -e
cd "$(dirname "$0")"; F="$(cd ../face && pwd)"; O="$PWD/build"
for s in awake asleep; do
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --user-data-dir="$O/chrome-$s" \
    --force-device-scale-factor=1 --window-size=1080,2340 --screenshot="$O/face-$s.png" "file://$F/face.html?$s" > "$O/face-$s.txt" 2>&1 &
done; wait
B=/Applications/Blender.app/Contents/MacOS/Blender
for v in hero,back,side,neck,inside,keys curious,head,asleep,tall; do "$B" -b -P render.py -- "$O/pictures" "$v" 128 1600 > "$O/render-$(echo "$v" | cut -c1-4).txt" 2>&1 & done; wait
for v in curious asleep back side keys neck inside head tall; do cp "$O/pictures/$v.jpg" "../heron-$v.jpg"; done; cp "$O/pictures/hero.jpg" ../heron.jpg
