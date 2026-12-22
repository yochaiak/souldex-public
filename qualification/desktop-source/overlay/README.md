# Install SOULDEX Desktop from source

Desktop and Workbench 0.73.0 for Apple silicon. This kit builds the app on your Mac. Setup needs a compatible local toolchain and network access to fetch the pinned build dependencies. A SOULDEX account, paid model and Apple Developer membership are unnecessary for this source route.

## 1. Check the download and the Mac

Compare the downloaded ZIP's SHA-256 with the checksum on the same official GitHub release before extracting the kit. In the extracted folder, verify its contents.

```sh
/usr/bin/shasum -a 256 -c SHA256SUMS
```

Use an Apple silicon Mac with a graphical login, APFS home, the macOS 26 SDK or newer and at least 24 GiB of free build space. If you already have the free toolchain, run the readiness check in Terminal. Otherwise, use the [Mac guide](MAC.md) for the tools and exact reference versions.

```sh
./SOULDEX.command ready
```

## 2. Build and open

```sh
./SOULDEX.command setup
./SOULDEX.command open
```

The **setup** command fetches the dependencies from the reviewed source locks, builds offline, and checks the Desktop renderer and paired Workbench before activating the install. Use **open** for the installed app so it uses its managed local profile. Alternatively, run `./SOULDEX.command` and choose option **1** to set up and open in one flow.

Use `./SOULDEX.command install` for an offline build when you already have the required caches. No model downloads occur during setup. Open **Local models** later if you want inference and have compatible local assets.

## Try it with the supplied data

```sh
./SOULDEX.command sample
./SOULDEX.command verify
./SOULDEX.command example "$HOME/SOULDEX-sample.xlsx"
```

The sample shows invoice A102 short by 25 cents and refuses an ambiguous match. The native **example** command uses the installed runtime and writes a validated workbook to a new path. **Verify** starts a disposable profile and checks that the renderer, Workbench and disabled background queue are ready.

[Maintenance, offline builds and recovery](MAC.md) · [Included software and notices](THIRD_PARTY_NOTICES.md) · [Developer guide](DEVELOPMENT.md) · [Security reporting](https://github.com/yochaiak/souldex-public/security/policy)

This source kit installs a local build under the account that runs it. Use a separate macOS account if you need an independent access boundary. The [signed binary distribution](https://github.com/yochaiak/souldex-public/issues/2) has a separate qualification.
