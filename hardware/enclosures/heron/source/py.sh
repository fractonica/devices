#!/bin/sh
# python with what the checks need, in a throwaway environment
exec uv run -q --with trimesh,python-fcl,manifold3d,shapely,scipy,numpy,mapbox_earcut,networkx python "$@"
