#!/bin/sh
# Everything, in order: parts, weights, checks, assembly, plates, pictures. About four minutes.
# all.sh [parts | nopics]
set -e
cd "$(dirname "$0")"; mkdir -p build; rm -f build/*.log
python3 build.py > build/build.log || { cat build/build.log; exit 1; }
./py.sh scene.py
[ "$1" = parts ] && exit 0
./py.sh mass.py > build/mass.log
python3 mech.py > build/mech.log
for p in awake rest curious tall reach; do ./py.sh check.py fit $p > build/fit-$p.log 2>&1 & done
for c in neck head look key tip; do ./py.sh check.py $c > build/$c.log 2>&1 & done
./py.sh assemble.py > build/assemble.log 2>&1 &
wait
./py.sh plates.py > build/plates.log
[ "$1" = nopics ] || sh pictures.sh
grep -l "FAIL\|LOOK\|Traceback" build/*.log && exit 1 || echo "nothing failed"
