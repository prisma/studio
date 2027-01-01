# Benchmark baselines

One file per suite (`<suite>.json`), always taken from a run of `.github/workflows/bench.yml` on GitHub Actions (a push run on `main`, except the first), never from a local machine. Review a change here like code: the pull request says which run it came from.

The browser benchmark (`ui`) has no file here: a pull request is compared with the newest successful run on `main` instead.

How to read the comparison and update these files: "CI reporting job" in [`Architecture/benchmark.md`](../../Architecture/benchmark.md).
