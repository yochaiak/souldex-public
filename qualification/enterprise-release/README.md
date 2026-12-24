# Enterprise release records

Each folder holds the checks of one Enterprise release. `build.py` rebuilds its source packages from the release tag:

```sh
python3 -B qualification/enterprise-release/build.py --ref enterprise-v0.28.0 --output /tmp/enterprise-0.28.0
```

Commit numbers in files written up to 24 December 2026 can belong to an earlier numbering of the same contents. The release tags lead to the present commits.

## Linux checks

The Linux check of each release below ran again on 24 December 2026. Each run rebuilt the release files byte for byte and passed on Ubuntu 24.04 x86-64.

| Release | Run |
| --- | --- |
| 0.28.0 | [51619576256](https://github.com/yochaiak/souldex-public/actions/runs/51619576256) |
| 0.27.0 | [51619572232](https://github.com/yochaiak/souldex-public/actions/runs/51619572232) |
| 0.26.0 | [51619568504](https://github.com/yochaiak/souldex-public/actions/runs/51619568504) |
| 0.25.0 | [51619564378](https://github.com/yochaiak/souldex-public/actions/runs/51619564378) |
| 0.24.0 | [51619533432](https://github.com/yochaiak/souldex-public/actions/runs/51619533432) |

The pages of 0.27.0 and 0.28.0 are fixed by a checksum list and still link to the first run, which is no longer online.
