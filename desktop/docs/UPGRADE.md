# Move a journal and keep a way back

## New install

In a packaged app, Desktop uses `$HOME/.souldex/Studio` and Workbench uses `$HOME/.souldex/Workbench`. A loose development build uses `.private/Studio` and `.private/Workbench` in its checkout. A 32-character hexadecimal `SOULDEX_STUDIO_NAMESPACE` adds the same suffix to the two separate directories. Test with a fresh ID and the [starter example](../examples/reconcile/README.md). Close both processes before backing up or switching profiles. Keep the same executable, home and ID to reopen one project.

## Earlier checkout-backed Studio

**Trying this source preview? Stop after the synthetic check.** The development shell reads its checkout. The importer writes only to a new Studio namespace under the selected home. The example and development shell cannot open that copy.

```sh
python3.11 -IBS tools/migrate-history.py --self-test
```

The [importer](../tools/migrate-history.py) accepts a closed `conversations.sqlite` file that you own. Use the original file, with no symbolic links, additional hard links or SQLite sidecars. Each conversation needs a matching 32-character lowercase hexadecimal ID, a text title and a list of user or assistant messages with text content. The limits are **96 MiB per conversation and 192 MiB total**, measured on the serialized UTF-8 records after conversion. Text and titles can still disclose sensitive information even when attachments are removed.

### Only with a compatible packaged reader

1. Close both versions and finish any pending writes. Keep the old binary, workspace, project folders and a protected backup. Use only a trusted journal you own. If SQLite sidecars are present, return to the old application and arrange a clean checkpoint. Do not delete those files.
2. After the self-test, select the original regular file using its full resolved path. Replace the example path with your own.

   ```sh
   python3.11 -IBS tools/migrate-history.py --source "/absolute/path/to/old/.private/Studio/conversations.sqlite"
   ```

3. Record the new namespace. The importer writes to `$HOME/.souldex/Studio-<id>`. Only a compatible packaged app using that exact home and ID can open it. The loose development build looks under the checkout. Keep using the earlier app for existing journals. Full migration remains unqualified.
4. Select any sources afresh. Historical messages can describe earlier permissions and outputs. They grant no new access.

The importer opens the original database read-only and creates a new namespace. It copies compatible message text, roles, titles, IDs for conversations and timestamps into new records. It strips attachments, grants, receipts, version references and automatic learning settings. It never merges an existing namespace. Keep the old version to access projects, Workbench tasks, binary attachments and records the importer cannot interpret.

## Rollback

Close the new app. Restore the earlier source build and its matching profile selection. Use the previous namespace, or unset `SOULDEX_STUDIO_NAMESPACE` for the original default. Keep both versions and a protected copy of each closed journal until you verify your messages and selected files. Never open a newer database with an older build. A transcript import is a one-way copy.
