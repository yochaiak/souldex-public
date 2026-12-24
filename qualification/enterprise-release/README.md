# Enterprise release records

Each folder holds the checks of one Enterprise release. `build.py` rebuilds its source packages from the release tag:

```sh
python3 -B qualification/enterprise-release/build.py --ref enterprise-v0.28.0 --output /tmp/enterprise-0.28.0
```

Commit numbers in files written up to 24 December 2026 can belong to an earlier numbering of the same contents. The release tags lead to the present commits.
