# Changelog 2026-12-04 - supertutor v0.3.0

The gate now reads every language correctly, the docs agree with the gate, and the conversational
scenarios run as an executable eval.

## Gate fixes (`templates/lesson-gate.mjs`)

- **Any script, not just ASCII.** Text was reduced to `a-z0-9` before checking, so a correct Korean,
  Chinese or Thai definition failed as "too thin". Words are now counted with `Intl.Segmenter`, and
  combining marks (Devanagari, Thai vowel signs) are kept. Full-width `？` counts as a question mark.
- **Jargon must really be unpacked.** Repeating a term inside the definition used to count as
  unpacking it. Every `jargonTerms` entry now needs its own plain-language `unpacked` gloss of at least
  two words.
- **Hint ladder order.** A bottom-out (level 3) needs both a level-1 and a level-2 hint first on the same
  stuck point, and level 2 needs level 1 before it. `hintLevel` must be the number 1, 2 or 3. A teach
  turn restarts the ladder (all ladders when it names no stuck point).
- **A vault needs all three control files.** A missing `ladder-state.json` now fails instead of silently
  skipping the mastery check.
- **Review dates.** `reviewSchedule` entries take `{conceptId, interval, dueAt}` with `dueAt` an ISO
  timestamp with timezone, so a returning session can tell due from not-yet-due. Legacy `{conceptId, due}`
  entries stay valid and count as due now.

## Instruction fixes

- **One `gapType` vocabulary.** `feynman.md`, `pedagogy-core.md`, `first-principles.md` and `tutor.md`
  told the tutor to write long labels (`missing causal chain`) that the gate rejects. They now show the
  gate's values (`causal`, `circular`, `jargon`, `boundary`, `example`, `analogy`, `none`) with the label
  beside them, and gradings are a top-level `gradings[]` array.
- **Who writes mastery.** The critic was told both to write `mastered:true` and to write nothing but
  its report, and it ran the gate before the write, so the mastery check never ran. Now the critic records
  a candidate entry, runs the gate, and keeps or removes it; the tutor owns later rescheduling and
  demotion.
- **No pretest on untaught material** in `cognitive-load.md`; placement in `first-principles.md` only when
  observed; the Frame example says `placement: unmeasured`; a misconception about an untaught concept
  goes to LEARN first.
- `modalities.md` lists the `verbal` structure the gate already accepts; `interview-check.md` reads the
  hint log from `lesson-claims.json`.
- **Shorter router.** `SKILL.md` went from 18.1 KB to 13 KB by pointing to the reference files instead of
  restating them; the size warning dropped to 14,000 characters so it cannot grow back unnoticed.
- **Trigger description** names what learners actually say (learn, study, continue a chapter, quiz,
  review) and excludes debugging and codebase explanations.

## Templates

- `lesson-template.html` now passes the HTML lesson gate it is built for (it had no `<dfn>`).
- TOC, pager and quiz feedback text follow `<html lang>` (en, ko, zh, ja; English fallback).
- `material-card.html` says the dialogue continues in the conversation, matching the default delivery.

## Eval harness (`tests/eval/`)

- The 12 conversational scenarios are now `tests/eval/scenarios.json`, run by
  `node tests/eval/run-evals.mjs` against a real model (one call per scenario, opt-in) with an optional
  LLM judge. Each run checks the reply and the vault the skill leaves behind.
- The model gets a disposable copy of the skill, so it cannot edit the gate that grades it.
- `bash tests/run-all.sh` self-tests the harness offline with a fake model: every good run passes,
  every bad run fails, and every check type is tripped by at least one bad run.

## Verification

- `bash tests/run-all.sh`: all green (new: 23 gate regression cases, eval self-test).
- Live eval, run by hand twice before release (reports not committed), 2 of 12 scenarios on
  `claude-sonnet-5-5`: `day15-new-chapter` passed both times; `untaught-idk` failed both times because
  the tutor asked two questions in one turn - a real skill miss the eval is meant to catch, left open.
- Not run: the other 10 live scenarios and the LLM judge.
