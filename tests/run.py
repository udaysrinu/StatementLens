"""Run every test without pytest:  PYTHONPATH=src python3 tests/run.py [test_module ...]

Prints one line per failure and a final count; exits non-zero if anything failed.
"""
import contextlib
import importlib
import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
here = os.path.dirname(os.path.abspath(__file__))
mods = sys.argv[1:] or [f[:-3] for f in sorted(os.listdir(here)) if f.startswith("test_") and f.endswith(".py")]
total = bad = 0
for name in mods:
    mod = importlib.import_module("tests." + name)
    for fn_name in sorted(n for n in dir(mod) if n.startswith("test_")):
        fn = getattr(mod, fn_name)
        if not callable(fn):
            continue
        total += 1
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                fn()
        except Exception as e:  # report and keep going: one failure must not hide the rest
            bad += 1
            print(f"FAIL {name}.{fn_name} :: {type(e).__name__} {str(e)[:160]}")
print(f"{total - bad}/{total} passed")
if total and not bad:
    print("ALL TESTS PASSED")          # printed only when every test ran and none failed
sys.exit(0 if total and not bad else 1)
