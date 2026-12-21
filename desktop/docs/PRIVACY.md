# Privacy and trust boundaries

Use `SOULDEX_LOCAL_ONLY=1` for the [starter example](../examples/reconcile/README.md). It disables the Studio web request route. It is an application switch, not an operating-system network firewall. Installing uncached dependencies, optional model services and database connectors have separate network requirements. For a disconnected review use prepopulated caches, synthetic data and a disconnected Mac.

| Location | What it can contain | How to handle it |
| --- | --- | --- |
| Packaged `$HOME/.souldex/Studio` or development `.private/Studio` | Conversations, project versions, grants and derived data | Protect the checkout and the selected home. |
| Packaged `$HOME/.souldex/Workbench` or development `.private/Workbench` | Local task state | An explicit namespace adds the same suffix to both Studio and Workbench directories. |
| User-selected workspace or export destination | Indexes, cached material, generated files | Disconnect sources and separately review what was retained or exported. |
| `.private/` in the build directory | Prepared package payloads, build outputs and locally signed candidates | Exclude from source, issues and attachments. |

The application validates the owner and permissions of its private root. Selecting a file grants scoped access. Changing or revoking access can invalidate later work. Earlier answers, materialized indexes and exports can still contain sensitive content. Disconnect before changing the files and select their new versions explicitly.

A local journal contains readable text. Protect the account, disk and backups accordingly. A separate Studio namespace changes the journal name. It does not isolate a process from another process running as the same account. Optional tools can need separate host permissions. Review [data access](DATA.md) and [local models](LOCAL-MODELS.md) before enabling them.

Never attach a real journal, private key, evaluation log, dataset or unredacted screen recording to a public issue. Use the [synthetic records](../examples/reconcile/README.md) to reproduce a fault. Report sensitive problems through the [security policy](../SECURITY.md).
