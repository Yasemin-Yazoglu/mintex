# mintex

**Explanations for your code that tell you when they're outdated.**

Comments go stale without anyone noticing. mintex lets you write an explanation
for a function or component, shows it when you double-click the name, and flags
it when the code has changed since it was written.

## Features

- **Double-click** a function or component to read its explanation, at its
  definition or where it's used.
- **Add, edit and delete** explanations without touching your source files.
- **Outdated warnings:** if the code changes, a ⚠ marker appears next to the function.
- **Approve or update:** confirm that the explanation still holds, or rewrite it.
  Either way the warning disappears.
- **Shared with your team:** explanations are stored in `mintex.json` in your
  project. Commit it along with your code.

## Requirements

Built for JavaScript and TypeScript. Other languages may work if their VS Code
language extension reports functions and definitions.