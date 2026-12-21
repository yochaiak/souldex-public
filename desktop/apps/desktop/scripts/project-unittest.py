"""Run selected local unittest modules inside the native read-only check sandbox."""
import contextlib
import importlib
import io
import json
import os
import sys
import unittest


MAX_CASES = 4096
MAX_DIAGNOSTICS = 8
ROOT = os.getcwd()
PREFIX = ROOT + os.sep
MODULES = {}
DIAGNOSTICS = []


class Quiet(io.TextIOBase):
    def write(self, text):
        return len(text)

    def writable(self):
        return True


def diagnostic(err, fallback):
    kind, error, trace = err
    path, line = fallback, 0
    while trace is not None:
        filename = trace.tb_frame.f_code.co_filename
        if filename.startswith(PREFIX):
            path, line = filename[len(PREFIX):], trace.tb_lineno
        trace = trace.tb_next
    reason = kind.__name__ + ': ' + str(error)[:300]
    note = {"path": path, "line": line, "reason": reason}
    if len(DIAGNOSTICS) < MAX_DIAGNOSTICS and note not in DIAGNOSTICS:
        DIAGNOSTICS.append(note)
    return reason


def test_path(test):
    identity = test.id()
    return next((path for module, path in MODULES.items()
                 if identity == module or identity.startswith(module + '.')), '')


class Result(unittest.TestResult):
    def __init__(self):
        super().__init__()
        self.passed = 0

    def addSuccess(self, test):
        super().addSuccess(test)
        self.passed += 1

    def addUnexpectedSuccess(self, test):
        super().addUnexpectedSuccess(test)
        if len(DIAGNOSTICS) < MAX_DIAGNOSTICS:
            DIAGNOSTICS.append({"path": test_path(test), "line": 0,
                                "reason": 'Unexpected success: ' + test.id()[:240]})

    def addExpectedFailure(self, test, err):
        self.expectedFailures.append((test, ''))

    # The standard result tracks failures, subtests, fixture errors and
    # skips. Keep their local failure location without a full traceback.
    def _exc_info_to_string(self, err, test):
        return diagnostic(err, test_path(test))


def load(path, loader):
    parts = path[:-3].split('/')
    if not path.endswith('.py') or not all(part.isidentifier() for part in parts):
        raise ImportError('The test path is not an importable Python module.')
    name = '.'.join(parts)
    MODULES[name] = path
    module = importlib.import_module(name)
    if getattr(module, '__file__', None) != os.path.join(ROOT, path):
        raise ImportError('The test name resolved outside the selected file.')
    return loader.loadTestsFromModule(module)


def main(paths):
    # Load unittest and its trusted standard-library dependencies before
    # exposing project module names. Only local source directories are added.
    sys.path.insert(0, ROOT)
    if os.path.isdir(os.path.join(ROOT, 'src')):
        sys.path.insert(1, os.path.join(ROOT, 'src'))
    suite, loader, result = unittest.TestSuite(), unittest.TestLoader(), Result()
    import_errors = import_skips = 0
    with contextlib.redirect_stdout(Quiet()), contextlib.redirect_stderr(Quiet()):
        for path in paths:
            try:
                suite.addTests(load(path, loader))
            except unittest.SkipTest:
                import_skips += 1
            except BaseException:
                import_errors += 1
                diagnostic(sys.exc_info(), path)
        discovered = suite.countTestCases()
        if discovered > MAX_CASES:
            return {"limitExceeded": True}
        result.startTestRun()
        try:
            suite.run(result)
        finally:
            result.stopTestRun()
    return {"files": len(paths), "discovered": discovered, "started": result.testsRun,
            "passed": result.passed, "skipped": len(result.skipped) + import_skips,
            "expectedFailures": len(result.expectedFailures),
            "unexpectedSuccesses": len(result.unexpectedSuccesses),
            "failures": len(result.failures), "errors": len(result.errors) + import_errors,
            "diagnostics": DIAGNOSTICS}


if __name__ == '__main__':
    print(json.dumps(main(sys.argv[1:]), ensure_ascii=True))
