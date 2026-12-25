# Spice Language Support

Language support for `.spc`: Python-compatible code, optional Spice syntax,
optional static checking, and explicit native numeric types.

## Features

- Compiler-backed diagnostics, completion, hover, imports, definitions, and outline.
- Numeric completion/hover from the compiler registry, with wrapping ranges,
  floating precision, complex components, and C ABI aliases.
- Syntax highlighting for Python suites, optional braces, async/match syntax,
  structs, typed arrays, numeric literals, formatted/template/raw/byte strings,
  decorators, and numeric operators.
- With `spice.emit` set to `pyx` or `exe`, warnings for code that declares C types
  but stays in Python, or errors after `# spice - strict c: on`.
- Python, Cython-source, and executable builds for files and projects.
- Run Python or native output after a successful build, using literal process
  arguments. Paths with spaces or shell characters are not shell commands.

## Setup

Install the matching current `spice-lang` and `spice-lsp` in your Python
environment, then install the extension. For a local compiler checkout, build
and install its wheel first; `.spc` compiler sources are not an editable Python
package. The current server requires the compiler's implicit-import registry.

Configure executable paths when your environment is not on PATH:

```json
{
  "spice.compilerPath": "path/to/environment/Scripts/spicy.exe",
  "spice.lspServerPath": "path/to/environment/Scripts/spice-lsp.exe",
  "spice.pythonPath": "path/to/environment/Scripts/python.exe",
  "spice.emit": "py",
  "spice.strictTypes": false
}
```

Use the corresponding `bin/` executables outside Windows.

## Build and Run

`Spice: Compile Current File` and `Spice: Compile Project` use `spice.emit`:

| Target | Output |
|---|---|
| `py` | Python source; Run uses `spice.pythonPath`. |
| `pyx` | Cython extension source; build it as an extension before importing. |
| `exe` | Native executable with an embedded Python runtime. Run starts the built executable. |

Executable builds come with the Python runtime in a folder of their own, which on
Linux and macOS takes Python 3.11 or newer. They require Cython and a C compiler.
Cython source cannot be run directly through Run; select `py` or `exe` for that
command.

`spice.strictTypes` is optional for **all three targets**. Explicit native
representation constraints are validated even with it off. Changing target or
strict mode refreshes editor diagnostics by restarting the LSP.

`Spice: Check Syntax` analyzes the selected target without generating artifacts.
`spice.projectEntry` selects the workspace-relative entry for project builds;
`spice.outputDirectory` defaults to `build`. `spice.lookupPaths` adds module search
paths and expands `${workspaceFolder}`.

## Native types

```python
def increment(value: int64) -> int64 {
    return value + 1;
}

value: uint8 = 255;
value += 1;
assert value == 0;
```

No imports are needed for `int8` through `int64`, `uint8` through `uint64`,
`float32`/`float64`, `complex64`/`complex128`, or the registered C aliases.
Explicit imports from `spice.numbers` also work. Ordinary `int` remains arbitrary
precision; ordinary `float` keeps Python semantics on every target. Arithmetic
and representation rules come from the compiler/runtime, not the editor.

Snippets include `def` for a dynamic Python function, `native_def` for an explicit
numeric signature, and `native_var` for a numeric declaration, alongside the
existing interfaces, modifiers, enums, data classes, structs, and compile-time annotations.

## Development

```sh
npm ci
npm test
npm run package
```

Numeric highlighting is generated from the installed compiler registry:

```sh
python scripts/update-language.py
python scripts/update-language.py --check
```

Use the matching compiler environment (or set `PYTHONPATH` to its built stage).
The grammar is committed, so ordinary extension packaging needs only Node.
