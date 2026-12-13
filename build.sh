#!/usr/bin/env bash
# Roam Depot build entry point (executed on ubuntu-24.04).
# Produces extension.js at the repository root with zero external dependencies.
set -euo pipefail
node bin/build.mjs
