(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.PromptModels = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Provider guidance, checked at each source on 2026-12-23. It changes often: when you update it,
  // reread the sources and change CHECKED_ON. Google's pages were read from copies saved on
  // 2026-11-02. Nothing here affects the score.
  var CHECKED_ON = '2026-12-23';

  var EFFORT_LABELS = {
    low: 'Low: simple or speed-sensitive work',
    medium: 'Medium: balanced',
    high: 'High: hard reasoning, code or analysis',
    xhigh: 'Extra high: long coding or agent runs',
    max: 'Max: only when tests show it helps'
  };

  var TARGETS = {
    any: {
      label: 'Any current model',
      effort: ['low', 'medium', 'high'],
      defaultNote: 'most current models start at medium',
      setting: 'the reasoning effort or thinking level setting',
      sampling: 'Leave temperature, top_p and top_k unset. Newer Claude models can reject them and Gemini 4 ignores them.',
      notes: [
        'Say each thing once. Extra emphasis and stock instructions add length, not quality.',
        'Add a role, examples or a self-check only when a test shows the answer needs it.'
      ],
      sources: []
    },
    claude: {
      label: 'Claude (Anthropic)',
      effort: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultNote: 'medium on Opus 5.6 and Sonnet 5.6, high on Fable 5.2',
      setting: 'output_config.effort',
      sampling: 'Leave temperature, top_p and top_k unset. Newer Claude models can return an error if you send them.',
      notes: [
        'XML-style tags help Claude tell instructions, context and examples apart.',
        'Say what to do instead of what to avoid.'
      ],
      sources: [
        ['Prompting best practices', 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices'],
        ['Prompting Claude Opus 5.6', 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6'],
        ['Effort', 'https://platform.claude.com/docs/en/build-with-claude/effort']
      ]
    },
    gpt: {
      label: 'GPT (OpenAI)',
      effort: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultNote: 'medium on GPT-6.3',
      setting: 'reasoning.effort',
      settingNote: 'Max is for the Responses API. Chat Completions can reject it.',
      sampling: 'Leave temperature and top_p unset. OpenAI warns that they can cause errors on some reasoning models.',
      notes: [
        'Keep instructions brief and direct, and describe the end result you want.',
        'Try removing broad formatting and style rules one at a time. Keep the ones your work depends on.'
      ],
      sources: [
        ['Latest model guide', 'https://developers.openai.com/api/docs/guides/latest-model'],
        ['Reasoning best practices', 'https://developers.openai.com/api/docs/guides/reasoning-best-practices'],
        ['Reasoning models', 'https://developers.openai.com/api/docs/guides/reasoning']
      ]
    },
    gemini: {
      label: 'Gemini (Google)',
      effort: ['low', 'medium', 'high'],
      defaultNote: 'medium on Gemini 4 Argon',
      setting: 'thinking_level',
      sampling: 'Leave temperature, top_p and top_k unset. Gemini 4 ignores them.',
      notes: [
        'State the goal plainly and skip persuasive wording.',
        'Pick Markdown headings or XML tags and use the same one throughout.'
      ],
      sources: [
        ['Prompt design strategies', 'https://ai.google.dev/gemini-api/docs/prompting-strategies'],
        ['Gemini 4 Argon guide', 'https://ai.google.dev/gemini-api/docs/generate-content/latest-model'],
        ['Thinking', 'https://ai.google.dev/gemini-api/docs/generate-content/thinking']
      ]
    }
  };

  // Each rule looks at the features that analyzePrompt() reports and returns a tip or nothing.
  var RULES = [
    function settingsInText(f, target) {
      if (!f.settingsInText) return '';
      return 'Take the model settings out of the prompt. Text cannot change them, so set ' + TARGETS[target].setting + ' where you run it.';
    },
    function writtenReasoning(f, target) {
      if (!f.writtenReasoning) return '';
      if (target === 'claude') return 'Drop the request to write out its reasoning. Opus 5.6 can refuse it. Raise the effort setting instead.';
      if (target === 'gpt') return 'Drop "think step by step" or "explain your reasoning". OpenAI says it is unnecessary and can make results worse.';
      if (target === 'gemini') return 'You can usually drop the request to spell out its reasoning. Gemini already thinks before it answers.';
      return 'Drop the request to think step by step. Current models already reason, so raise the effort setting instead.';
    },
    function forceful(f, target) {
      if (!f.forceful) return '';
      if (target === 'claude') return 'Swap words like CRITICAL and MUST for a plain instruction. Newer Claude models can overreact to them.';
      return 'Swap words like CRITICAL and MUST for a plain instruction, and say why it matters if that is not obvious.';
    },
    function longMaterial(f, target) {
      if (!f.materialAfterInstructions) return '';
      if (target === 'claude' && f.materialWords >= 15000) return 'Move the long source material above your instructions. Anthropic recommends this for very long inputs.';
      if (target === 'gemini' && f.materialWords >= 2000) return 'Put the long source material first and your question at the very end.';
      return '';
    },
    function examples(f, target) {
      if (!f.examples && target === 'gemini') return 'Google recommends a few varied examples. Too many can make the answer copy them.';
      if (!f.examples && f.labelsItems) return 'You ask it to label items or match a style. If results vary, add two or three examples that cover the tricky cases.';
      if (f.examples && target === 'gpt') return 'Try it without the examples first. If you keep them, make sure they agree with your instructions.';
      return '';
    },
    function selfCheck(f, target) {
      if (f.selfCheck && target === 'claude') return 'If you run this on Opus 5, remove the self-check. That model checks its own work, and asking again adds time and cost.';
      return '';
    },
    function negativeOnly(f) {
      return f.negativeOnly ? 'Several lines say only what to avoid. Say what to do instead.' : '';
    },
    function mixedDelimiters(f, target) {
      if (!f.mixedDelimiters) return '';
      return target === 'gemini' || target === 'any' ? 'The prompt mixes Markdown headings and XML tags. Use one of them throughout.' : '';
    },
    function answerLength(f, target) {
      if (f.lengthLimit) return '';
      if (target === 'claude') return 'If length matters, say so. Opus 5 can run long, and lowering effort does not reliably shorten it.';
      if (target === 'gemini') return 'Gemini answers briefly by default. Ask for detail if you want it.';
      return '';
    }
  ];

  function targetKey(target) {
    return Object.prototype.hasOwnProperty.call(TARGETS, target) ? target : 'any';
  }

  function tipsFor(target, analysis) {
    if (!analysis || !analysis.wordCount) return [];
    var key = targetKey(target);
    return RULES.map(function (rule) { return rule(analysis.features, key); }).filter(Boolean);
  }

  // Keeps a chosen effort when the model changes, or falls back to the highest one it supports.
  function normalizeEffort(target, effort) {
    var levels = TARGETS[targetKey(target)].effort;
    if (!effort || !Object.prototype.hasOwnProperty.call(EFFORT_LABELS, effort)) return '';
    return levels.indexOf(effort) !== -1 ? effort : levels[levels.length - 1];
  }

  function settingsFor(target, effort) {
    var key = targetKey(target);
    var model = TARGETS[key];
    var level = normalizeEffort(key, effort);
    return {
      target: key,
      label: model.label,
      effort: level || 'default',
      effortText: level
        ? 'Set ' + model.setting + ' to ' + level + '.'
        : 'Leave ' + model.setting + ' at the model\'s default (' + model.defaultNote + ').',
      note: level === 'max' && model.settingNote ? model.settingNote : '',
      sampling: model.sampling,
      notes: model.notes,
      sources: model.sources,
      checkedOn: CHECKED_ON
    };
  }

  return {
    CHECKED_ON: CHECKED_ON,
    EFFORT_LABELS: EFFORT_LABELS,
    TARGETS: TARGETS,
    tipsFor: tipsFor,
    normalizeEffort: normalizeEffort,
    settingsFor: settingsFor
  };
}));
