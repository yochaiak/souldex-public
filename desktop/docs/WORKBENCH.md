# Workbench · local repair

The [desktop guide](../apps/desktop/README.md) describes the optional repair workflow. Workbench verifies a proposed edit against authorized files and checks. Its release version must match Desktop.

## Work with a folder

Open **New task → Choose local files → Choose folder** and select [dispatch](../examples/repair/dispatch). Choose the editable module and the primary assertion test, then review any helper imports. Selecting a folder alone never grants permission to run arbitrary commands. Inspect the draft, approved inputs and regression test before execution.

## Check imports and understand failures

Use **Preview selected files**. Resolve missing imports with the corresponding authorized helpers. Preserve relative paths and use only trusted synthetic files for a first run. Compare the original result with the proposed result. A failing regression or an unverified run must block a claim of repair.

## Answer a missing example

When **Add an example** is available, enter the intended result, inspect the generated assertion and confirm the new draft. The original task stays intact. This teaches the expected behavior for a particular task. The expected result came from the user.

## Choose which earlier changes to compare

In a named project use **Find a previous fix → Compare earlier changes**. Select two verified originals. Inspect their paths, inputs, assertions and results before deciding whether either applies to your new task.

## Refresh matches during a comparison

Refresh the available history after another task finishes. Compare the displayed task and version identifiers. If the source or selection changed, request a new preview and authorize its new scope.

## Compare conflicting tests

Two assertions can demand different results for one input. Inspect both requirements with their authors. A passing primary check alone cannot justify exporting a change that breaks the other requirement. An export needs a separate approval.
