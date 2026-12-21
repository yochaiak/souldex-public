# Choose a way to run SOULDEX

This [source edition](../releases/compatibility.json) pairs Desktop and Workbench. The [release procedure](RELEASE.md) sets separate requirements for a distributable native installer.

| Goal | First result | What is available |
| --- | --- | --- |
| Inspect a chat and check the amounts | Run `python3.11 -IBS tools/preview-sample.py` from the project root | Four [synthetic CSV cases](../examples/reconcile/README.md). The script checks a saved session offline. |
| Try Desktop 0.73.0 | [Build on Apple silicon](INSTALL.md), use a new namespace, select two sample files | Native sources and matched Workbench. A prepared toolchain and dependency cache are required. No public installer. |

## Where the answer comes from

The [architecture diagram](API.md) follows the English or Hebrew chat through a native permission check. The current file grant determines which bytes a reader may inspect. A literal lookup can cite a Word paragraph. The exact calculator handles supported compatible quantities. A separate [optional model](LOCAL-MODELS.md) can help with open-ended requests. Check the citations before acting on an answer.

The [Workbench](WORKBENCH.md) uses a paired local interface. Studio and Workbench keep separate journals under the same [profile selection](UPGRADE.md). Conversations in one profile can share Workbench task state.

## Limits and maintenance

Windows, Linux, Intel Macs and public signed installers remain unqualified here. The [pinned Engine source](../releases/engine.lock) is included. Registry packages, optional models and private workspaces are separate. Prepare [dependencies](INSTALL.md#3--populate-a-fresh-cache) separately.

1. Retain a verified previous build and a consistent backup. Follow [Desktop recovery](UPGRADE.md).
2. Compare [version history](../CHANGELOG.md), the [input inventory](../releases/dependencies.csv) and the [release procedure](RELEASE.md). Build into a fresh directory and test synthetic data first.
3. Check that permissions still apply after reopening and restoring. A restored file can have a different identity. A denied old receipt must stay denied. Reauthorize the source and perform a fresh calculation when required.
4. For a failed upgrade, stop the new component and reopen the matching old version and backup. Keep real files, credentials and journal entries out of bug reports. See [private reporting](../SECURITY.md).

For the independently released [SOUL Engine](https://github.com/yochaiak/soul-engine) and [research studies](https://yochaiak.github.io/soul-research/), follow their versioned documentation. An experimental research result does not change this product’s behavior.
