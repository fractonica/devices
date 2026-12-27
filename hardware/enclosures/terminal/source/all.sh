#!/bin/sh
# Everything, in order: parts, assembly, checks, plates, pictures. About three minutes.
# all.sh [folder of the reference prints, tegdif/Reinforced/Print]
set -e
cd "$(dirname "$0")"; mkdir -p build
python3 build.py > build/build.log
python3 assemble.py
python3 scene.py
python3 cable.py > build/cable.log
for c in rest down close stand screws "swing 3" "swing 5" "swing 7"; do python3 check.py $c > "build/check-$(echo $c | tr -d ' ').log" 2>&1 & done
for p in face back deck tray plate neck foot clamp moon-face moon-back bead; do python3 check.py overhang $p > build/check-overhang-$p.log 2>&1 & done
[ -n "$1" ] && python3 check.py spec "$1" > build/check-spec.log 2>&1 &
wait
python3 plates.py > build/plates.log
