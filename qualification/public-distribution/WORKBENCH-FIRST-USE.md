# Workbench 0.73.1 development demonstration

**Note of 25 December 2026.** The current release is [Desktop 0.76.0](https://github.com/yochaiak/souldex-public/releases/tag/desktop-v0.76.0). This recording was made with 0.73.1 and has not been repeated with 0.76.0.

The SOULDEX site shows a synthetic TypeScript repair captured from the 0.73.1 Workbench components running against the actual isolated guest. The test adapter supplies the folder picker and WebView transport. The check does not start the normal installed macOS window or use a language model. [Published source tag](https://github.com/yochaiak/souldex-public/tree/desktop-v0.73.1/desktop) · [Separate guided installation verification](https://github.com/yochaiak/souldex-public/releases/tag/desktop-v0.73.1).

## What ran

On Apple silicon with macOS 26.2, the published folder fixture admitted four files from the example project. The guest reviewed the editable source, the primary check, the regression check and the read-only helper.

| Check in the guest | Original | Candidate |
| --- | --- | --- |
| `tests/quote.test.ts` | Failed, assertion at line 5 | Passed |
| `tests/guard/retained.test.ts` | Passed | Passed |

Workbench returned the candidate for review and showed the exact one-line change in `src/rates/total.ts`. The fixture verified that the original directory contents were preserved and did not export or apply the patch. Model input and output were both zero. This result is scoped to the published synthetic fixture. It does not measure open-ended model-assisted coding or competitive performance.

## Reproduce the capture

1. Start with a disposable checkout of [Desktop 0.73.1](https://github.com/yochaiak/souldex-public/tree/desktop-v0.73.1/desktop) on an Apple silicon Mac. Prepare the [pinned build inputs](../../desktop/docs/INSTALL.md) and the [separately verified offline guest](../../desktop/workers/guest/README.md).
2. In the disposable copy only, use the following test entry point as `apps/desktop/src/main.tsx`. It mounts the shipped Workbench components for the browser fixture. No production entry point was changed.

   ```tsx
   import { createRoot } from 'react-dom/client'
   import { Workbench } from './Workbench'
   import { WorkspaceHost } from './WorkspaceHost'
   import './styles.css'

   createRoot(document.getElementById('root')!).render(<WorkspaceHost view={Workbench}/>)
   ```

3. Build the renderer and run the exact fixture with prepared offline dependencies. Set `CHROMIUM_BIN` to a compatible Chromium executable if it differs from the default Chrome channel.

   ```sh
   cd apps/desktop
   npm ci --offline --ignore-scripts --no-audit --no-fund
   npm run build
   DESKTOP_SCREENSHOTS=1 cargo test --offline --locked \
     --manifest-path src-tauri/Cargo.toml \
     folder::tests::browser_to_guest_dispatch -- --ignored --exact --nocapture
   ```

The fixture includes captures of file selection, review in English and Hebrew, and the evidence panel under `.test-output/`. The site's extra diff capture was taken by opening the Changes tab after the same fixture recorded a verified review. Review real task results before applying changes to an original project.
