// Prints the final book digest of the demo's speed-run flow from a native
// build: `native_digest <seed> <ops>`. web/tests/engine.test.mjs requires the
// WebAssembly build to produce the same value.

#include <cstdint>
#include <cstdio>
#include <cstdlib>

#include "web/engine/bindings.cpp"

int main(int argc, char** argv) {
  if (argc != 3) {
    std::fputs("usage: native_digest SEED OPS\n", stderr);
    return 2;
  }
  const auto seed = static_cast<std::uint32_t>(std::strtoul(argv[1], nullptr, 10));
  const auto ops = static_cast<std::int32_t>(std::strtol(argv[2], nullptr, 10));
  mb_flow_prepare(seed, ops);
  mb_flow_run(0, ops);
  std::printf("0x%08x%08x\n", mb_flow_digest_high(), mb_flow_digest_low());
  return 0;
}
