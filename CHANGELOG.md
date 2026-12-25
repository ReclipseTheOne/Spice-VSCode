# Change Log

## 0.5.0-1

- Align with Spice 0.5 numeric semantics and implicit types, including signed/unsigned integers, floats, complex types, and C aliases.
- Keep static typing optional for all emits; configure builds and diagnostics with `spice.emit`.
- Run Python or native executables as process tasks, honor the selected Python environment, and stop on failed compilation or cancelled saves.
- Refresh Python keyword, string, numeric-literal, operator, and indentation highlighting.
- Generate numeric highlighting from the compiler registry; add dynamic/native function snippets.
- Highlight `struct`, typed arrays, template strings and `lazy import`; add a struct snippet.
- Ask before overwriting generated files that were edited by hand.
- Bundle the Python runtime with executables on Linux and macOS too, as the compiler does.
- Fix the `switch` snippet, which didn't compile.
- Remove `spice.checkBuiltinOverrides` and its command, which did nothing.

## 0.2.0

- Add syntax highlighting for annotations: `@name` (runtime decorator) and `@!name` (compile-time, processed then stripped).
- Add snippets for `enum`, `data class`, and `switch`/`case`/`default` blocks.
- Add annotation snippets (`@`, `@!`, and the built-in `@!print_on_call`).

## 0.1.0

- Initial release: syntax highlighting, snippets, and LSP integration for `.spc`
  files (interfaces, abstract/final/static modifiers, enums, data classes,
  generics, and scientific notation).
