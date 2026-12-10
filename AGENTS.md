# Agent Contribution & Commit Guidelines

## 1. Semantic Commit Coherence

Every commit MUST represent a **single, semantically coherent unit of change**.

- Do not bundle unrelated bug fixes, feature additions, UI tweaks, and refactors into a single commit.
- Split multi-part work into clean, logically self-contained commits so each commit can be understood, reviewed, bisected, or reverted independently.
- Ensure the repository builds and passes relevant tests at each commit boundary whenever practical.

## 2. Commit Message Structure

Keep commit messages concise and structured. After a short subject line, every commit body MUST briefly include the following **three mandatory sections**, followed by one **optional free-form message**:

1. **Why**: Why this change is being made (motivation, bug impact, or architectural goal).
2. **Problems**: Obstacles, edge cases, trade-offs, or pitfalls encountered while designing or implementing the change (state `None` only if genuinely trivial).
3. **Changes**: A concise summary of what actually changed in the code or documentation.
4. **Free Message** *(Optional / Non-mandatory)*: Any open-ended remark, follow-up idea, or context worth preserving for future readers or agents.

### Commit Template

```text
<type>: <concise summary of the semantic unit>

Why: <1-3 lines explaining why this change is needed>
Problems: <1-3 lines describing issues, edge cases, or trade-offs encountered>
Changes: <1-3 lines summarizing the concrete modifications>
Note: <optional free-form message; omit if not needed>
```

## 3. Git Identity & Attribution for AI Agents

When an AI model creates a commit:

- Set both Git **Author** and **Committer** name to the human-readable model name (e.g., `Gemini 4 Carbon`).
- Set both Git **Author** and **Committer** email to a `noreply` address (e.g., `noreply@google.com`).
- Do not mutate the user's global or shared repository Git identity permanently; pass `-c user.name="..." -c user.email="..."` per commit (or equivalent environment variables).
- Never push to remote repositories unless explicitly instructed by the user.
