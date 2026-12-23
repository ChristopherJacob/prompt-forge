(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.PromptBuilder = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Offered by the "Use a suggested role" button. Never added on its own.
  var SUGGESTED_ROLES = {
    general: 'You are a precise, practical assistant.',
    research: 'You are a careful research analyst who distinguishes evidence from inference.',
    coding: 'You are a senior software engineer who writes maintainable, tested code.',
    extraction: 'You are a data extraction specialist who returns consistent, machine-readable output.',
    strategy: 'You are a pragmatic business strategist who balances ambition, risk, and execution detail.',
    creative: 'You are a creative director with strong taste and clear editorial judgment.',
    agent: 'You are an autonomous workflow planner who keeps state and works incrementally.'
  };

  function normalizeLines(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map(function (line) { return line.trim(); })
      .filter(Boolean)
      .join('\n');
  }

  function numbered(text) {
    var clean = normalizeLines(text);
    if (!clean) return '';
    var lines = clean.split('\n');
    var alreadyNumbered = lines.some(function (line) { return /^\d+[.)]\s+/.test(line); });
    if (alreadyNumbered) return clean;
    return lines.map(function (line, index) { return (index + 1) + '. ' + line.replace(/^[-*]\s+/, ''); }).join('\n');
  }

  function sentence(text) {
    return /[.!?:]$/.test(text) ? text : text + '.';
  }

  // Picks a tag that the text does not already close, so pasted material cannot end its own section.
  function safeTag(tag, body) {
    var lower = body.toLowerCase();
    var name = tag;
    for (var n = 2; lower.indexOf('</' + name) !== -1; n++) name = tag + '_' + n;
    return name;
  }

  // Returns a run of the quote or backtick character longer than any run inside the text.
  function safeFence(character, body) {
    var longest = 2;
    var runs = body.match(new RegExp(character + '{3,}', 'g')) || [];
    runs.forEach(function (run) { longest = Math.max(longest, run.length); });
    return new Array(longest + 2).join(character);
  }

  // Pasted headings, or a code fence that never closes, would run into the sections that follow.
  function breaksMarkdown(body) {
    var fences = body.match(/^\s{0,3}(`{3,}|~{3,})/gm) || [];
    return /^\s{0,3}#{1,6}\s/m.test(body) || fences.length % 2 === 1;
  }

  function createSection(style, title, tag, body, isMaterial) {
    var clean = String(body || '').trim();
    if (!clean) return '';
    if (style === 'xml') {
      var name = safeTag(tag, clean);
      return '<' + name + '>\n' + clean + '\n</' + name + '>';
    }
    if (style === 'quotes') {
      if (!isMaterial) return title + ':\n' + clean;
      var quotes = safeFence('"', clean);
      return title + ':\n' + quotes + '\n' + clean + '\n' + quotes;
    }
    if (isMaterial && breaksMarkdown(clean)) {
      var fence = safeFence('`', clean);
      clean = fence + '\n' + clean + '\n' + fence;
    }
    return '### ' + title + '\n' + clean;
  }

  function buildPromptFromData(data) {
    var style = data.delimiterStyle || 'markdown';
    var quality = data.quality || [];

    var context = [];
    if (data.audience) context.push('Audience: ' + data.audience);
    if (data.context) context.push(data.context);

    var output = [];
    if (data.outputFormat) output.push('Format: ' + sentence(data.outputFormat));
    if (data.lengthTarget) output.push('Length: ' + sentence(data.lengthTarget));
    if (data.tone) output.push('Tone and style: ' + sentence(data.tone));
    if (data.structure) output.push('Required structure:\n' + data.structure);

    return [
      createSection(style, 'Role', 'role', data.role),
      createSection(style, 'Objective', 'objective', data.objective),
      createSection(style, 'Success criteria', 'success_criteria', data.successCriteria),
      createSection(style, 'Context', 'context', context.join('\n\n'), style === 'quotes'),
      createSection(style, 'Source material', 'source_material', data.sourceMaterial, true),
      createSection(style, 'Instructions', 'instructions', numbered(data.instructions)),
      createSection(style, 'Constraints and non-goals', 'constraints', data.constraints),
      createSection(style, 'Preferred behavior', 'preferred_behavior', data.positiveGuidance),
      createSection(style, 'Output format', 'output_format', output.join('\n')),
      createSection(style, 'Examples', 'examples', data.examples, true),
      createSection(style, 'Quality checks', 'quality_checks', numbered(quality.join('\n')))
    ].filter(Boolean).join('\n\n');
  }

  return {
    SUGGESTED_ROLES: SUGGESTED_ROLES,
    normalizeLines: normalizeLines,
    numbered: numbered,
    buildPromptFromData: buildPromptFromData
  };
}));
