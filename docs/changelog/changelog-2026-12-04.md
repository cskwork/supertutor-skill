# Changelog 2026-12-04 - supertutor v0.2.0

New chapters are taught before they are tested, and review needs evidence of prior learning.

## Behavior changes (PR #1, by Freya0525)

- **"Continue" is not evidence of learning.** A new or unknown chapter starts in LEARN at its first
  untaught concept instead of a review quiz or a three-probe diagnostic. Evidenced pending work resumes;
  explicit assessment requests may still question first.
- **First teaching is separate from practice hints.** "Not learned / teach basics first" switches to a
  direct explanation (definition, principle, complete worked example with execution/results). The hint
  ladder applies only to practice on taught concepts.
- **Review requires evidence** for each reviewed concept: a teaching record, observed work, or the
  learner's explicit report. A new chapter allows at most one brief related review.
- **Conversation is the default delivery** (`terminal-text`). HTML cards in `material/` are optional
  supplements; an explicit `html-card` preference is kept, with the core explanation still in chat.
- **Concept progress and resume pointers** in `ladder-state.json`: `conceptProgress[]` with
  `not-started | taught | practicing | mastered`, `currentChapter`, `currentConcept`,
  `lastInteractionAt`, `nextAction`. All fields are optional; legacy vaults pass unchanged and missing
  values stay unknown.
- **Gate:** `lesson-gate.mjs` validates the optional progress fields and accepts `phase: "teach"` turns
  (must name a recorded `conceptId`, must omit `hintLevel`). `mastered` progress still needs the
  independent mastery record.
- `ladder-state.example.json` is now an empty seed so new vaults never inherit sample achievements.

## Doc sync (follow-up)

- `README.ko.md` translated to the new behavior (was an English banner over the old text).
- `reference/interview-check.md` hint-ladder row: the "I don't know" rule now matches the gate and names
  its real control file (`lesson-claims.json` `turns[]`, not `ladder-state.json`).
- `agents/tutor.md` WRITE schema lists the `phase` and `conceptId` turn fields.
- `reference/mastery-ladder.md` no longer refers to the removed DIAGNOSE step.
- `docs/index.html` landing page loop steps 2, 4, 5 and the hint-ladder gate row updated.

## Verification

- `bash tests/run-all.sh`: all green, including 20 new progress/teaching scenarios.
- Not run: the conversational scenarios in `tests/teaching-entry-scenarios.md` (they need a live
  model-driven session).
