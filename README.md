<img src="assets/icon.svg" alt="Prompt Forge logo, a winking dog" width="96" height="96">

# Prompt Forge

Prompt Forge is a simple, elegant, local-first web app for building and scoring AI prompts. It helps you state the goal, the context and what "done" looks like, assembles a lean prompt, and rates the finished prompt from 1 to 100.

## What it does

- Guided prompt builder that adds only the sections you fill in
- Live prompt score from 1 to 100, with points taken off for contradictions, repetition and filler
- Target model picker (Claude, GPT, Gemini or any) with advice drawn from each provider's own guide
- Reasoning effort setting, shown beside the prompt and never written into it
- Optional role, examples and self-checks, all off until you add them
- Four checks (goal, context, done, lean) and a strict copy gate that blocks weak prompts
- Light and dark mode
- Local draft saving with `localStorage`
- Prompt export as `.txt`
- Score export as JSON
- Optional PWA installation when served over `localhost` or HTTPS
- No API key, account, build tool, or external dependency required

## Fast install

### Option 1: Open directly

1. Unzip the folder.
2. Open `index.html` in a modern browser.

This works for normal use. PWA installation and service-worker caching require Option 2.

### Option 2: Run locally and install as an app

From the unzipped folder:

```bash
python3 -m http.server 8080
```

Then open:

```text
http://localhost:8080
```

Your browser may show an install option. The in-app "Install app" button appears when the browser supports PWA installation.

## Optional Node start

If you prefer npm as a launcher:

```bash
npm start
```

This runs the same Python local server command through `package.json`.

## Scoring model

The score is a local, heuristic rating from 0 to 100, computed by `analyzePrompt()` in `scoring.js`. It is the same for every target model.

The analyzer first separates your instructions from pasted source material and examples. Then it sorts each sentence into a request, a question, a rule or a fact, and looks for four things. Plain wording counts: "end by asking for a repair date" is a definition of done, with no special phrase needed. A heading with nothing useful under it earns nothing, and a prompt doesn't need headings to score well.

| Category | Max | Points |
|---|---|---|
| Clear goal | 30 | A task or question with a subject (20) + enough detail to act on (10) |
| Useful context | 25 | One of these (15), two or more (25): background facts, a named reader, source material |
| Definition of done | 25 | A stated finish line, a target to reach, or requirements the answer must meet (17) + something you could check (8) |
| Output format and limits | 20 | What the answer looks like (12) + a length, fields or what to do when there is nothing to report (8) |

Points then come off for what gets in the way:

| Penalty | Max | What triggers it |
|---|---|---|
| Contradictions | 50 | 25 for each clash it recognizes: length limits, "only" formats, brief and exhaustive, formal and casual, "use X" and "do not use X", asking or not asking questions, or outside sources |
| Repetition | 30 | 6 for each repeated instruction, plus more for words used over and over |
| Filler and vague words | 20 | Stock phrases (4 each), lines made only of prompt terms (5 each), vague words after the first two (2 each) |
| Overlong instructions | 5 | More than 1400 words of instructions, not counting source material or examples |

A role, examples, self-checks, tone and safety rules don't add or remove points. They help some prompts and some models, so the app offers them as options and tips.

### Score labels

| Score | Label |
|---|---|
| 90 to 100 | Excellent prompt |
| 80 to 89 | Strong prompt |
| 70 to 79 | Good prompt |
| 50 to 69 | Needs detail |
| 1 to 49 | Needs work |
| 0 | No prompt yet |

### Strict mode

Strict mode allows copying at a score of 60 or more, when the goal and lean checks pass. The context and done checks are advice: they lower the score but never block, because pattern matching misses them in some good prompts.

| Check | Condition | In strict mode |
|---|---|---|
| Goal | The prompt has a task or question with a subject | Blocks |
| Context | It has background, a named reader or source material | Advice |
| Done | It says what the answer must include, reach or stay within | Advice |
| Lean | No contradictions, and fewer than 12 penalty points each for repetition and filler | Blocks |

### Tuning

Weights, penalties, thresholds, blocking checks and filler words live in `SCORING_CONFIG` at the top of `scoring.js`, including the strict-mode threshold.

### Limitations

The score reads patterns, not meaning. It can miss a goal that is worded unusually, and it only understands English. Test important prompts on real model outputs.

In the last check on 40 prompts it had not been tuned on, strict mode allowed 18 of 20 good prompts and blocked all 8 thin ones and 8 of 12 bad ones. Three of the four bad prompts it missed contradicted themselves in ordinary wording, so don't rely on it to catch every contradiction. Those prompts now live in `tests/fixtures/prompts.json`, and most of the misses have been fixed since.

## Target model and reasoning effort

The model picker changes the effort levels on offer and the tips beside the prompt. The effort setting replaces the temperature note that version 1.0 wrote into prompts: text in a prompt can't change a model's settings, newer Claude models can reject `temperature`, and Gemini 4 ignores it.

| Target | Where to set effort | Levels |
|---|---|---|
| Claude | `output_config.effort` | low, medium, high, xhigh, max |
| GPT | `reasoning.effort` | low, medium, high, xhigh, max |
| Gemini | `thinking_level` | low, medium, high |

Not every model from a provider supports every level. The advice lives in `models.js` with its sources and the date it was last checked. Provider guidance changes often, so recheck it now and then.

## Reference basis

The advice draws on the public prompting guides from Anthropic, OpenAI and Google listed below. The scoring weights are this project's own judgment, not a provider's.

## Files

```text
prompt-forge/
  index.html        App markup
  styles.css        Light/dark responsive UI
  app.js            Form, scoring display, exports, storage, PWA hooks
  builder.js        Turns the form into a prompt
  scoring.js        Scores a prompt
  models.js         Effort levels and advice for each target model
  manifest.json     PWA metadata
  sw.js             Offline cache service worker
  assets/           Logo and app icons
  tests/            Unit tests (npm ci, then npm test)
  prompt-forge.zip  The runnable app, for direct download
```

## Privacy

Prompt Forge runs in the browser. It does not call any AI API or send prompts to a server. Drafts are saved only in your browser's local storage.

## Reference links

- Anthropic, prompting best practices: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- Anthropic, prompting Claude Opus 5.6: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6
- Anthropic, effort: https://platform.claude.com/docs/en/build-with-claude/effort
- OpenAI, latest model guide: https://developers.openai.com/api/docs/guides/latest-model
- OpenAI, reasoning best practices: https://developers.openai.com/api/docs/guides/reasoning-best-practices
- OpenAI, reasoning models: https://developers.openai.com/api/docs/guides/reasoning
- Google, prompt design strategies: https://ai.google.dev/gemini-api/docs/prompting-strategies
- Google, Gemini 4 Argon guide: https://ai.google.dev/gemini-api/docs/generate-content/latest-model
- Google, thinking: https://ai.google.dev/gemini-api/docs/generate-content/thinking
