# Benchmark baselines

One results file per suite (`<suite>.json`), always taken from a run of `.github/workflows/bench.yml` on GitHub Actions (normally on `main`), never from a local machine. `pnpm bench:compare` refuses a baseline that was not recorded on CI.

How to read the comparison and update these files: "CI reporting job" in [`Architecture/benchmark.md`](../../Architecture/benchmark.md).
