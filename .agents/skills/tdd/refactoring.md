# Refactor Candidates

After a TDD cycle, look for:

- **Duplication** → Extract function/class
- **Long methods** → Break into private helpers (keep tests on public interface)
- **Shallow modules** → Combine or deepen
- **Feature envy** → Move logic to where data lives
- **Primitive obsession** → Introduce value objects
- **Existing code** the new code reveals as problematic

For this repository's behavior-preserving refactoring discipline (separate hats, small verified steps, Rule of Three, seam-first splits, and code-smell checklist), see [`docs/standards/engineering-conventions.md`](../../../docs/standards/engineering-conventions.md#refactoring--code-evolution-principles).
