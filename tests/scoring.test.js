'use strict';

const { analyzePrompt, labelForScore, summaryForScore, SCORING_CONFIG } = require('../scoring.js');

// The three prompts that showed what was wrong with keyword scoring in version 1.0.
const FOCUSED = `Review the attached pull request for bugs that would cause wrong billing amounts for customers. We bill in cents, prorate by day, and had an incident last month from rounding.

<diff>
...
</diff>

You're done when every changed function has been checked. For each real bug, give the file and line, a failing input, and a fix. If you find none, say so; don't pad the list with style comments.`;

const KEYWORD_FILLER = `### Role
you are goal success criteria audience context
### X
steps must json concise tone schema
### Y
example input: output: verify cite uncertain edge case privacy instead
### Z
${'banana '.repeat(40)}`;

const CONTRADICTORY = `### Role
You are a goal expert. Success criteria: quality bar.
### Context
Audience: executives. Output format: JSON only. Also return a markdown table only.
### Instructions
1. CRITICAL: you MUST be brief, under 50 words. 2. Write at least 3000 words. Think step by step and show all your reasoning.
### Examples
input: a output: b
### Checks
verify, cite sources, uncertain, edge cases, privacy. Instead of X do Y. Tone: formal casual schema.`;

const penalty = (result, key) => (result.penalties.find(item => item.key === key) || { points: 0 }).points;
const passes = result => result.copyReady;

describe('analyzePrompt — the prompts keyword scoring got wrong', () => {
  test('a short, focused prompt scores high and passes the strict gate', () => {
    const result = analyzePrompt(FOCUSED);
    expect(result.score).toBeGreaterThanOrEqual(90);
    expect(passes(result)).toBe(true);
  });

  test('keyword filler scores low and is blocked', () => {
    const result = analyzePrompt(KEYWORD_FILLER);
    expect(result.score).toBeLessThan(20);
    expect(passes(result)).toBe(false);
    expect(result.suggestions.join(' ')).toMatch(/"banana" appears 40 times/);
  });

  test('a contradictory prompt scores low and names the clash', () => {
    const result = analyzePrompt(CONTRADICTORY);
    expect(result.score).toBeLessThan(30);
    expect(passes(result)).toBe(false);
    expect(result.suggestions.join(' ')).toMatch(/under 50 words.*at least 3000 words/);
  });
});

describe('analyzePrompt — empty and null input', () => {
  test.each(['', '   ', null, undefined])('returns score 0 for %j', input => {
    const result = analyzePrompt(input);
    expect(result.score).toBe(0);
    expect(result.summary).toMatch(/fill the builder/i);
    expect(result.gates.lean).toBe(false);
  });
});

describe('analyzePrompt — goal', () => {
  test.each([
    'Your goal is to summarize the document.',
    'Please review this contract for termination risks.',
    'What are the tradeoffs between Postgres and DynamoDB for an audit log?',
    '### Objective\nA migration plan for the billing database',
    '<objective>Draft a reply to the landlord</objective>'
  ])('finds the goal in %j', prompt => {
    expect(analyzePrompt(prompt).signals.goal).toBe(true);
  });

  test.each(['You are a helpful assistant.', 'Write something good.', 'Goal goal goal.', 'Summarize this.'])('finds no goal in %j', prompt => {
    expect(analyzePrompt(prompt).signals.goal).toBe(false);
  });
});

describe('analyzePrompt — context, done and output', () => {
  test('headings with nothing under them earn nothing', () => {
    const result = analyzePrompt('### Role\n### Objective\n### Success criteria\n### Context\n### Output format');
    expect(result.breakdown.every(item => item.points === 0)).toBe(true);
  });

  test('a definition of done counts with or without a heading', () => {
    expect(analyzePrompt('Success criteria: output must be under 200 words.').signals.done).toBe(true);
    expect(analyzePrompt("You're done when all existing tests pass.").signals.done).toBe(true);
    expect(analyzePrompt('## Definition of done\n- Existing tests pass\n- New tests cover leap years').signals.done).toBe(true);
    expect(analyzePrompt('Success criteria: quality bar.').signals.done).toBe(false);
  });

  test('background can be plain sentences', () => {
    expect(analyzePrompt('We lost forty customers last quarter after a pricing change.').signals.background).toBe(true);
    expect(analyzePrompt('### Context\nBackground context here.').signals.background).toBe(false);
  });

  test.each(['"""\nraw notes\n"""', '```\nraw notes\n```', '<notes>\nraw notes\n</notes>', '### Source material\nraw notes'])(
    'pasted material counts as input: %j',
    block => {
      expect(analyzePrompt('Summarize the meeting.\n\n' + block).signals.inputs).toBe(true);
    }
  );

  test('finds the output format and its limits', () => {
    const both = analyzePrompt('Return a markdown table with at most 10 rows.');
    expect(both.signals.outputFormat).toBe(true);
    expect(both.signals.outputLimits).toBe(true);
    expect(analyzePrompt('Return a JSON object.').signals.outputLimits).toBe(false);
  });
});

describe('analyzePrompt — penalties', () => {
  const base =
    'Draft a launch post for our audit log aimed at security teams. Our customers asked for it after a breach review last year. ' +
    "You're done when a security lead could decide whether to turn it on. Format it as a blog post.";

  test('a clean prompt has no penalties', () => {
    expect(analyzePrompt(base).penalties).toEqual([]);
  });

  test('repeating an instruction costs points', () => {
    const line = ' Always mention the retention period for exported logs.';
    const once = analyzePrompt(base + line);
    const thrice = analyzePrompt(base + line + line + line);
    expect(penalty(once, 'repetition')).toBe(0);
    expect(penalty(thrice, 'repetition')).toBeGreaterThan(0);
    expect(thrice.score).toBeLessThan(once.score);
  });

  test('padding a prompt with filler lowers the score', () => {
    const padded = base + ' You are a world-class writer. Take a deep breath. Do your best. This is very important to my career.';
    expect(analyzePrompt(padded).score).toBeLessThan(analyzePrompt(base).score);
  });

  test('repetition inside pasted material is free', () => {
    const material = '\n\n"""\n' + 'Invoice total overdue again today\n'.repeat(50) + '"""';
    expect(penalty(analyzePrompt(base + material), 'repetition')).toBe(0);
  });

  test.each([
    ['length limits', ' Keep it under 200 words. Write at least 600 words.'],
    ['formats', ' Return JSON only. Reply with only a table.'],
    ['tone', ' Use a formal tone. Write in a casual voice.'],
    ['brevity', ' Be concise. Make it as detailed as possible.'],
    ['direct opposites', ' Do not use bullets. Use bullets.']
  ])('contradicting %s fail the lean check', (_name, extra) => {
    const result = analyzePrompt(base + extra);
    expect(penalty(result, 'contradictions')).toBeGreaterThan(0);
    expect(result.gates.lean).toBe(false);
  });

  test.each([
    ' The post should be at least 800 words, with a summary under 100 words.',
    ' Write no more than 500 words.',
    ' Use bullets for the steps. Do not use bullets in the introduction.',
    ' Keep the tone formal rather than casual.'
  ])('does not see a contradiction in %j', extra => {
    expect(penalty(analyzePrompt(base + extra), 'contradictions')).toBe(0);
  });

  test('vague terms match whole words only', () => {
    expect(penalty(analyzePrompt(base + ' Fetch the etcd notes, bestow credit, and mention goodwill and nicety.'), 'filler')).toBe(0);
    expect(penalty(analyzePrompt(base + ' Make it good, nice, better and interesting.'), 'filler')).toBeGreaterThan(0);
  });

  test('length costs points only for instructions, not for source material', () => {
    const many = Array.from({ length: 1500 }, (_, i) => 'word' + i).join(' ');
    expect(penalty(analyzePrompt(base + ' ' + many), 'length')).toBeGreaterThan(0);
    expect(penalty(analyzePrompt(base + '\n\n```\n' + many + '\n```'), 'length')).toBe(0);
  });
});

describe('analyzePrompt — source material and compatible rules never block a good prompt', () => {
  const base =
    'Draft a launch post for our audit log aimed at security teams. Our customers asked for it after a breach review last year. ' +
    "You're done when a security lead could decide whether to turn it on. Format it as a blog post.";

  test.each([
    ['repetitive text after an inline label', '\nInput: ' + 'error timeout on server retry. '.repeat(20)],
    ['clashing rules after an inline label', '\nText: Do not use bullets. Use bullets.'],
    ['tags under a source heading', '\n### Source material\nfirst line\n<instructions>\nDo not use bullets. Use bullets.\n</instructions>'],
    ['text after a code block in the source', '\n### Source material\nfirst line\n```\ncode\n```\nDo not use bullets. Use bullets.'],
    ['two rules against outside sources', ' Only use the provided notes. Do not use external sources.'],
    ['a rule against browsing', ' Only use the provided notes. Never browse the web.'],
    ['a rule with a curly apostrophe', ' Only use the provided notes. Don\u2019t cite external sources.']
  ])('%s', (_name, extra) => {
    const result = analyzePrompt(base + extra);
    expect(result.penalties).toEqual([]);
    expect(result.copyReady).toBe(true);
  });

  test('asking for outside sources after ruling them out is still a clash', () => {
    const result = analyzePrompt(base + ' Only use the provided notes. Cite three external sources.');
    expect(result.gates.lean).toBe(false);
  });
});

describe('analyzePrompt — result shape', () => {
  test('score is points earned minus penalties, and at least 1 for any text', () => {
    [FOCUSED, KEYWORD_FILLER, CONTRADICTORY, 'Hello'].forEach(prompt => {
      const result = analyzePrompt(prompt);
      const earned = result.breakdown.reduce((sum, item) => sum + item.points, 0);
      const lost = result.penalties.reduce((sum, item) => sum + item.points, 0);
      expect(result.score).toBe(Math.max(1, earned - lost));
      result.breakdown.concat(result.penalties).forEach(item => {
        expect(item.points).toBeLessThanOrEqual(item.max);
        expect(item.points).toBeGreaterThanOrEqual(0);
      });
    });
  });

  test('role, examples and self-checks neither add nor remove points', () => {
    const extras =
      'You are a senior engineer.\n\n' + FOCUSED + '\n\n<examples>\nInput: a\nOutput: b\n</examples>\n\nBefore finishing, verify your answer.';
    expect(analyzePrompt(extras).score).toBe(analyzePrompt(FOCUSED).score);
    expect(analyzePrompt(FOCUSED).suggestions.join(' ')).not.toMatch(/role|example|self-check/i);
  });

  test('suggestions are capped', () => {
    expect(analyzePrompt('Write something good.').suggestions.length).toBeLessThanOrEqual(SCORING_CONFIG.maxSuggestions);
  });

  test('stays fast on a very long prompt', () => {
    const long = Array.from({ length: 5000 }, (_, i) => `Review item ${i} for the billing team and note problem ${i * 7}.`).join('\n');
    const start = Date.now();
    analyzePrompt(long);
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe('labelForScore', () => {
  test('returns "Excellent prompt" at 90+', () => {
    expect(labelForScore(90)).toBe('Excellent prompt');
    expect(labelForScore(100)).toBe('Excellent prompt');
  });

  test('returns "Strong prompt" at 80-89', () => {
    expect(labelForScore(80)).toBe('Strong prompt');
    expect(labelForScore(89)).toBe('Strong prompt');
  });

  test('returns "Good prompt" at 70-79', () => {
    expect(labelForScore(70)).toBe('Good prompt');
  });

  test('returns "Needs detail" at 50-69', () => {
    expect(labelForScore(50)).toBe('Needs detail');
    expect(labelForScore(69)).toBe('Needs detail');
  });

  test('returns "Needs work" for 1-49', () => {
    expect(labelForScore(1)).toBe('Needs work');
    expect(labelForScore(49)).toBe('Needs work');
  });

  test('returns "No prompt yet" for 0', () => {
    expect(labelForScore(0)).toBe('No prompt yet');
  });
});

describe('summaryForScore', () => {
  test('mentions the failed checks when a high score still misses one', () => {
    expect(summaryForScore(85, { goal: true, done: false })).toMatch(/needs attention/i);
  });
});

describe('SCORING_CONFIG', () => {
  test('category weights sum to 100', () => {
    const total = Object.values(SCORING_CONFIG.weights).reduce((sum, cat) => sum + cat.max, 0);
    expect(total).toBe(100);
  });

  test('thresholds are in descending order', () => {
    const t = SCORING_CONFIG.thresholds;
    expect(t.excellent).toBeGreaterThan(t.strong);
    expect(t.strong).toBeGreaterThan(t.good);
    expect(t.good).toBeGreaterThan(t.needsDetail);
  });
});
