#!/usr/bin/env bash
set -euo pipefail
mkdir -p dist/cloudflare
node_modules/.bin/esbuild worker/cloudflare.js --bundle --format=esm --platform=browser --conditions=browser --target=es2022 --loader:.html=text --loader:.css=text --outfile=dist/cloudflare/index.js
