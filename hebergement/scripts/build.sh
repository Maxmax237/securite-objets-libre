#!/usr/bin/env bash
set -euo pipefail
mkdir -p dist/server dist/.openai
node_modules/.bin/esbuild worker/index.js --bundle --format=esm --platform=browser --conditions=browser --target=es2022 --loader:.html=text --loader:.css=text --outfile=dist/server/index.js
cp .openai/hosting.json dist/.openai/hosting.json
