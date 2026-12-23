#!/bin/sh
# Sets up a new lane, review or gate worktree of a lanewright run (worktreeSetup in
# .lanewright/profile.json). Runs from the worktree root.
#
# Installs the dependencies, and copies the shared decoder WASM build when there is one built from
# this worktree's sources: the build needs Docker, and without it the texture
# decode tests skip locally.
set -eu

npm ci --no-audit --no-fund

sh "$(dirname "$0")/decoder-wasm.sh" copy
