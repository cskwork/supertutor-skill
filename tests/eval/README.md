# Supertutor conversational evals

Run the real skill for one tutor turn in each of the 12 synthetic scenarios from
[the manual table](../teaching-entry-scenarios.md). The harness checks the
terminal reply, the saved learner state and the repository's lesson gate. Each
scenario runs in a fresh temporary workspace.

## Run

Requires Node.js 22. Live runs use a POSIX shell and Claude Code by default.
They cost one model call per scenario, plus one per scenario if a judge is configured.

```sh
node tests/eval/run-evals.mjs --only day15-new-chapter
node tests/eval/run-evals.mjs --self-test
```

Omit `--only` to run all 12 live. Use a comma-separated list to select several.
The offline self-test runs all scenarios with good and bad local fixtures and
validates every seeded vault against the real gate. It uses no model or network.

- `--runner '<command>'` overrides the default
  `claude -p --model claude-sonnet-5-5 --permission-mode acceptEdits --add-dir {skillRoot}`.
- `--judge '<command>'` opts into rubric grading. Its last JSON object on stdout
  must be `{"pass": true, "reason": "..."}` or the equivalent with `false`.
- Both commands receive their prompts on stdin and run from the temporary
  workspace. Use `{skillRoot}` as an unquoted shell argument for the repo path.
- `--timeout-ms 600000` is the per-scenario deadline, including the judge.
  `--keep` prints and preserves the temporary workspaces. `--out <file>` saves
  a JSON report with replies, vault changes and failure reasons.

## Add a scenario

Add a unique kebab-case ID and a conversation ending in the learner's message
to [scenarios.json](scenarios.json). Use a null seed for a new vault or override
the ladder and claims defaults for a returning learner. A null
`vaultSeed.ladder.conceptProgress` omits the legacy resume fields from the seed.

Use string names for checks without arguments and single-key objects for checks
with arguments. Vault paths start with `ladder` or `claims`. For example,
`ladder.conceptProgress[id=thread-basics].status` selects by ID and
`claims.gradings[0].gapType` selects by position. The `null` comparison accepts
an absent or null value. Add good and bad outcomes to
[fake-runner.mjs](fake-runner.mjs) and keep the self-test count aligned with the
manual table.

Deterministic checks cover observable signals. They cannot prove that a worked
example is correct and complete, a resumed exercise is the same one, or a
question or hint is pedagogically appropriate. The optional judge uses each
scenario's rubric for these judgments and can also make mistakes.
