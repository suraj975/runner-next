---
name: frontend-quality
description: For tickets that change user-facing web UI (React or Next.js components, forms, dialogs, tables, navigation, layout); opt in per job with skills: ["frontend-quality"].
phases: [implementation, fix, review]
default: false
---
# Frontend quality

## Fit the product

- Inspect the existing design system, tokens, components, routing, data hooks and nearby screens before editing.
- Reuse established components and interaction patterns; add a new primitive only when the current ones cannot express the behaviour.
- Keep the product's visual language; no one-off styles.

## Build the complete interaction

- Clear hierarchy, primary action, grouping and spacing at common viewport sizes.
- Semantic elements, associated labels, keyboard access, visible focus and meaningful accessible names.
- Every state the flow can reach: loading, empty, error, disabled, success, validation, overflow and long content.
- Clear ownership of state; do not copy server state into local state without a way to keep them in sync.
- For React: predictable render work, narrowly scoped effects, stable list keys, client boundaries no wider than needed.
- Do not hide essential information or actions on small screens; adapt layout deliberately.

## Verify the experience

- Run the type checks and component tests for the affected surface.
- Where the change is visible, exercise it as a user would if the environment allows a browser; otherwise say in the report that it was not checked visually.
- Check keyboard navigation, focus movement, responsive layout and error recovery.
- Judge against the acceptance criteria and the repository's existing screens, not personal taste.

## When reviewing

Apply the same list to the diff: missing states, inaccessible controls, a new component where an existing one fits, and layout that breaks at small widths are findings; taste is not.
