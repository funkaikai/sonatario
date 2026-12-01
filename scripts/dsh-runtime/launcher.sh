#!/bin/sh
set -eu

runtime=$(CDPATH= cd -- "$(/usr/bin/dirname -- "$0")" && pwd -P)
unset NODE_OPTIONS NODE_PATH
export PATH="$runtime:${PATH:-/usr/bin:/bin}"
exec "$runtime/node" "$runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" "$@"
