---
name: test-driven-development
description: Red, green, refactor for every behaviour change: a failing test first, watched to fail for the right reason, then the minimal code; adapted from the team's skill.
phases: [implementation, fix]
default: true
---
# Test-driven development

**No production code without a failing test first.** Code written before its test is deleted and redone test first.

## The cycle, per behaviour

1. **Red:** write one small test for one behaviour, with a clear name and real code (mocks only where unavoidable).
2. **Watch it fail:** run it. It must fail, and for the expected reason (the feature is missing), not a typo or an
   import error. A test that passes at once proves nothing: fix the test.
3. **Green:** write the simplest code that passes. No extra features, no "while I'm here".
4. **Watch it pass:** run it and the tests around it. All green, no new warnings.
5. **Refactor:** remove duplication and improve names with the tests green. Add no behaviour.

## For a bug

Write the test that reproduces the bug first and watch it fail; then fix. The test stays.

## Red flags: start over

- Code before the test, or a test added after "to cover it".
- A test that passed the first time it ran.
- "Too simple to test", "I'll test after", "I already checked it by hand".
- Rationalising why this case is different.

Use the repository's own runner for the affected project (for example `npm test -- my-app`), never a guessed
command.
