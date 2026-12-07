---
name: use-existing-components
description: When the change touches UI, build it from the project's component libraries (a design system package, the repo's shared components) instead of raw HTML elements or new look-alike components.
phases: [analysis, implementation, fix, review]
default: true
---
# Use the existing components

Most frontends are built on shared component libraries. A screen that uses a raw `<button>` or a
home-made table next to the library's `Button` and `DataGrid` looks different, behaves differently
(focus, loading, disabled, theming, translation, RTL) and has to be fixed later. If the change does
not touch UI, this skill does not apply.

## Know the libraries before you plan or write

- Read `package.json` (and the workspace's) for component libraries: a design system package
  (components such as `Button`, `Card`, `DataGrid`, `TextField`, `DatePicker`, `Modal`, `Tooltip`,
  `Spinner`, hooks such as `useToast`), an icon package, and the framework's own components.
- If the repository documents its components (a `docs/`, `.claude/` or Storybook folder), read
  that first: it names what each package provides and the patterns this product uses.
- Find what the project already uses and how: search imports, for example
  `git grep -h "from '@acme/ui'"` with the library's real name, and open the nearest screen that
  does something similar.
  Copy its pattern (props, form handling, table columns, toasts), not a pattern from memory.
- If `node_modules` is present, the library's type declarations list every export and its props.
  If it is not, existing usages in the repository are the reference.
- The repository's own shared components (for example a `libs/*/ui` or `components/` folder) come
  before writing anything new; they often wrap the library for this product.

## In the plan (analysis)

- For each piece of UI the ticket needs, name the component that will provide it and the existing
  screen it follows, in the step's detail: "Use `DataGrid` with `IColumn[]` as in
  `apps/admin/src/.../OrderList.tsx`".
- If no existing component fits, say so in the plan and why, and say where the new one will live
  (the shared components folder, not the page). Do not plan a new component that duplicates one.

## While building (implementation, fix)

- Never use a raw HTML element where a library component exists for it: `<button>` (use the
  library `Button`), `<input>`, `<select>`, `<textarea>` (form fields), `<table>` (`DataGrid` or the
  library table), `<dialog>` or a hand-made overlay (`Modal`, `DialogModal`), `<a>` for in-app
  navigation (the library link or the framework's `Link`), inline `<svg>` icons (the icon
  packages), a hand-made spinner or tooltip.
- Do not create a component that re-implements one the libraries already have, and do not wrap a
  library component only to restyle it. Use its props, variants and theme tokens instead of
  inline styles or new CSS.
- Plain layout elements (`div`, `span`, `section`, headings, lists) are fine where the libraries
  have no layout component the nearby screens use.
- If you truly need something the libraries lack, build it from library parts, put it with the
  shared components, and say so in the implementation report.

## When reviewing

- A raw HTML control, hand-made icon, or new component where a library component exists is a
  **high** finding. Cite the file and line and name the component that should be used, with an
  existing usage in the repository as evidence.
- A new shared component that the plan did not justify is a **medium** finding.
- Do not report layout elements or styling choices the libraries do not cover.
