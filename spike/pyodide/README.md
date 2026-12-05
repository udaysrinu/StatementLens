# Feasibility test: the Python pipeline in a browser

Does the unchanged `statementlens` + `inboxkit` code unlock and read a password-locked statement
inside a browser, and match the desktop app? Yes. Results are in `docs/product/hosted/design.md`.

    python3 make_fixture.py                      # made-up locked PDFs + the desktop result
    (cd ../../src && zip -qr ../spike/pyodide/pkg.zip statementlens -x '*/__pycache__/*')
    # add inboxkit from site-packages to pkg.zip the same way
    python3 -m http.server 5180 --bind 127.0.0.1 # then open http://127.0.0.1:5180/spike.html

The page prints `SAME AS DESKTOP` or the difference. All data is made up.
