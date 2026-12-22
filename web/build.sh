#!/usr/bin/env bash
# Builds the browser demo into web/dist: the engine compiled to WebAssembly
# plus the static site. Needs emcc 4.0.15 on PATH; without a local install:
#   docker run --rm -v "$PWD:/src" -w /src emscripten/emsdk:4.0.15 web/build.sh
# With --native it also builds web/dist-native/native_digest for the tests.
set -euo pipefail
cd "$(dirname "$0")/.."

XXHASH_VERSION=0.8.3
XXHASH_SHA256=17973c0dc49d9854ca26caa191f0e12f7a424b68858d9a78de3860d959d85e4b
deps=web/.deps/xxhash-$XXHASH_VERSION
if [[ ! -f "$deps/xxhash.h" ]]; then
  mkdir -p "$deps"
  curl -fsSL "https://raw.githubusercontent.com/Cyan4973/xxHash/v$XXHASH_VERSION/xxhash.h" -o "$deps/xxhash.h.part"
  echo "$XXHASH_SHA256  $deps/xxhash.h.part" | { sha256sum -c - 2>/dev/null || shasum -a 256 -c -; } >/dev/null
  mv "$deps/xxhash.h.part" "$deps/xxhash.h"
fi

engine=(src/order_book.cpp reference/reference_book.cpp tools/opgen/opgen.cpp)
flags=(-std=c++20 -O3 -DNDEBUG -DLOB_PRICE_LADDER_ARRAY=1 -DXXH_INLINE_ALL
  -Wall -Wextra -Wpedantic -Werror -I. -Iinclude -isystem "$deps")

if [[ "${1:-}" == "--native" ]]; then
  mkdir -p web/dist-native
  "${CXX:-c++}" "${flags[@]}" web/tests/native_digest.cpp "${engine[@]}" -o web/dist-native/native_digest
fi

rm -rf web/dist
mkdir -p web/dist
cp -R web/site/. web/dist/
emcc "${flags[@]}" -flto web/engine/bindings.cpp "${engine[@]}" -o web/dist/engine.mjs --no-entry \
  -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=web,node -sALLOW_MEMORY_GROWTH -sFILESYSTEM=0 \
  -sEXPORTED_RUNTIME_METHODS=HEAP32 -sINCOMING_MODULE_JS_API=wasmBinary
printf 'built web/dist (engine.wasm: %s bytes)\n' "$(wc -c < web/dist/engine.wasm | tr -d ' ')"
