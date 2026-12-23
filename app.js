(function () {
  'use strict';

  var selectors = {
    form: '#promptForm',
    finalPrompt: '#finalPrompt',
    buildPrompt: '#buildPrompt',
    copyPrompt: '#copyPrompt',
    downloadTxt: '#downloadTxt',
    downloadJson: '#downloadJson',
    loadSample: '#loadSample',
    saveDraft: '#saveDraft',
    resetAll: '#resetAll',
    strictMode: '#strictMode',
    themeToggle: '#themeToggle',
    installBtn: '#installBtn',
    scoreRing: '#scoreRing',
    scoreValue: '#scoreValue',
    scoreLabel: '#scoreLabel',
    scoreSummary: '#scoreSummary',
    suggestionsList: '#suggestionsList',
    breakdown: '#breakdown',
    targetModel: '#targetModel',
    reasoningEffort: '#reasoningEffort',
    suggestRole: '#suggestRole',
    settingsEffort: '#settingsEffort',
    settingsSampling: '#settingsSampling',
    modelTipsTitle: '#modelTipsTitle',
    modelTips: '#modelTips',
    modelSources: '#modelSources',
    copyGate: '#copyGate',
    copyHelp: '#copyHelp'
  };

  var fieldNames = [
    'taskType', 'targetModel', 'reasoningEffort', 'delimiterStyle', 'role', 'objective', 'successCriteria', 'audience', 'context',
    'sourceMaterial', 'instructions', 'constraints', 'positiveGuidance', 'outputFormat',
    'lengthTarget', 'tone', 'structure', 'examples'
  ];

  // Drafts saved before version 1.1 stored the quality checks by position, in this order.
  var LEGACY_CHECK_ORDER = ['criteria', 'assumptions', 'evidence', 'uncertainty', 'edge-cases', 'sensitive-data'];

  function $(selector) {
    return document.querySelector(selector);
  }

  function all(selector) {
    return Array.prototype.slice.call(document.querySelectorAll(selector));
  }

  function value(id) {
    var el = document.getElementById(id);
    if (!el) return '';
    if (el.type === 'checkbox') return el.checked;
    return String(el.value || '').trim();
  }

  function setValue(id, newValue) {
    var el = document.getElementById(id);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = Boolean(newValue);
    else el.value = newValue || '';
  }

  function checkedQualityItems() {
    return all('input[name="quality"]:checked').map(function (item) { return item.value; });
  }

  function getBuilderData() {
    var data = {};
    fieldNames.forEach(function (name) { data[name] = value(name); });
    data.quality = checkedQualityItems();
    return data;
  }

  function selectedTarget() {
    return $(selectors.targetModel).value;
  }

  // Lists only the effort levels the chosen model supports and keeps the current choice if it can.
  function renderEffortOptions(effort) {
    var select = $(selectors.reasoningEffort);
    var wanted = PromptModels.normalizeEffort(selectedTarget(), effort === undefined ? select.value : effort);
    var options = [['', 'Model default']].concat(PromptModels.TARGETS[selectedTarget()].effort.map(function (level) {
      return [level, PromptModels.EFFORT_LABELS[level]];
    }));
    select.innerHTML = options.map(function (option) {
      return '<option value="' + option[0] + '">' + escapeHtml(option[1]) + '</option>';
    }).join('');
    select.value = wanted;
  }

  function renderModelAdvice(analysis) {
    var target = selectedTarget();
    var settings = PromptModels.settingsFor(target, $(selectors.reasoningEffort).value);
    $(selectors.settingsEffort).textContent = settings.effortText + (settings.note ? ' ' + settings.note : '');
    $(selectors.settingsSampling).textContent = settings.sampling;
    $(selectors.modelTipsTitle).textContent = target === 'any' ? 'Tips for current models' : 'Tips for ' + settings.label;
    $(selectors.modelTips).innerHTML = PromptModels.tipsFor(target, analysis).concat(settings.notes).map(function (tip) {
      return '<li>' + escapeHtml(tip) + '</li>';
    }).join('');
    $(selectors.modelSources).innerHTML = settings.sources.length
      ? 'Checked ' + escapeHtml(settings.checkedOn) + ': ' + settings.sources.map(function (source) {
        return '<a href="' + escapeHtml(source[1]) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(source[0]) + '</a>';
      }).join(', ')
      : 'Pick a model above for advice from its own guide.';
  }

  function renderAnalysis(analysis) {
    var scorePct = analysis.score + '%';
    $(selectors.scoreRing).style.setProperty('--score', scorePct);
    $(selectors.scoreValue).textContent = analysis.score;
    $(selectors.scoreLabel).textContent = analysis.label;
    $(selectors.scoreSummary).textContent = analysis.summary;

    ['Goal', 'Context', 'Done', 'Lean'].forEach(function (name) {
      var el = document.getElementById('gate' + name);
      if (!el) return;
      var pass = analysis.gates[name.toLowerCase()];
      el.classList.toggle('pass', Boolean(pass));
      el.classList.toggle('fail', !pass && analysis.wordCount > 0);
    });

    var breakdownHtml = analysis.breakdown.map(function (item) {
      var pct = item.max ? Math.round((item.points / item.max) * 100) : 0;
      return '<div class="bar-row">' +
        '<div class="bar-meta"><strong>' + escapeHtml(item.label) + '</strong><span>' + item.points + '/' + item.max + '</span></div>' +
        '<div class="bar-track" aria-hidden="true"><div class="bar-fill" style="--w: ' + pct + '%"></div></div>' +
      '</div>';
    }).join('');
    var penaltiesHtml = analysis.penalties.map(function (item) {
      return '<div class="bar-row penalty">' +
        '<div class="bar-meta"><strong>' + escapeHtml(item.label) + '</strong><span>-' + item.points + '</span></div>' +
        '<div class="bar-track" aria-hidden="true"><div class="bar-fill" style="--w: ' + Math.round((item.points / item.max) * 100) + '%"></div></div>' +
      '</div>';
    }).join('');
    $(selectors.breakdown).innerHTML = breakdownHtml + penaltiesHtml;

    var suggestions = analysis.suggestions.length ? analysis.suggestions
      : [analysis.wordCount ? 'Nothing to fix here. Try it on real inputs and change it only where the answers fall short.' : 'Suggestions appear here once there is a prompt to score.'];
    $(selectors.suggestionsList).innerHTML = suggestions.map(function (item) { return '<li>' + escapeHtml(item) + '</li>'; }).join('');

    renderModelAdvice(analysis);

    var threshold = SCORING_CONFIG.copyGateThreshold;
    var strict = $(selectors.strictMode).checked;
    var gatesPassed = Object.keys(analysis.gates).every(function (key) { return analysis.gates[key]; });
    var canCopy = Boolean($(selectors.finalPrompt).value.trim()) && (!strict || (analysis.score >= threshold && gatesPassed));
    $(selectors.copyPrompt).disabled = !canCopy;
    var gate = $(selectors.copyGate);
    gate.classList.toggle('pass', canCopy);
    gate.classList.toggle('fail', !canCopy && analysis.wordCount > 0);
    gate.textContent = canCopy ? 'Copy ready' : (strict ? 'Score gate active' : 'Copy allowed');
    $(selectors.copyHelp).textContent = strict
      ? 'Strict mode requires a score of at least ' + threshold + ' and all four checks to pass before copying.'
      : 'Strict mode is off. You can copy any prompt, and the score still shows what could be better.';
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"]/g, function (char) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char];
    });
  }

  function updateAnalysis() {
    var analysis = analyzePrompt($(selectors.finalPrompt).value);
    renderAnalysis(analysis);
    persistDraft(false);
    return analysis;
  }

  function showToast(message) {
    var existing = document.querySelector('.toast');
    if (existing) existing.remove();
    var toast = document.createElement('div');
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.textContent = message;
    document.body.appendChild(toast);
    requestAnimationFrame(function () { toast.classList.add('show'); });
    window.setTimeout(function () {
      toast.classList.remove('show');
      window.setTimeout(function () { toast.remove(); }, 220);
    }, 2600);
  }

  function persistDraft(showMessage) {
    var data = getBuilderData();
    data.finalPrompt = $(selectors.finalPrompt).value;
    data.checks = all('input[name="quality"]:checked').map(function (input) { return input.dataset.check; });
    var serialized = JSON.stringify(data);
    if (serialized.length > 400000) {
      showToast('Draft is too large to save. Trim the source material or prompt text.');
      return;
    }
    try {
      localStorage.setItem('prompt-forge-draft', serialized);
      if (showMessage) showToast('Draft saved locally in this browser.');
    } catch (_e) {
      showToast('Could not save draft — browser storage may be full.');
    }
  }

  function restoreDraft() {
    var raw = localStorage.getItem('prompt-forge-draft');
    if (!raw) return false;
    try {
      var data = JSON.parse(raw);
      fieldNames.forEach(function (name) {
        if (Object.prototype.hasOwnProperty.call(data, name)) setValue(name, data[name]);
      });
      // Ignore a saved choice that this version does not offer.
      ['taskType', 'targetModel', 'delimiterStyle'].forEach(function (name) {
        var select = document.getElementById(name);
        if (select.selectedIndex < 0) select.selectedIndex = 0;
      });
      renderEffortOptions(data.reasoningEffort || '');
      var checks = Array.isArray(data.checks) ? data.checks : LEGACY_CHECK_ORDER.filter(function (_id, index) {
        return Array.isArray(data.qualityChecked) && data.qualityChecked[index];
      });
      all('input[name="quality"]').forEach(function (input) { input.checked = checks.indexOf(input.dataset.check) !== -1; });
      $(selectors.finalPrompt).value = data.finalPrompt || '';
      updateAnalysis();
      return true;
    } catch (error) {
      console.warn('Could not restore draft', error);
      return false;
    }
  }

  function loadSample() {
    $(selectors.form).reset();
    setValue('taskType', 'strategy');
    setValue('objective', 'Create a checklist our leadership team can use to approve prompts for internal AI workflows.');
    setValue('successCriteria', 'A reviewer who has never seen the checklist can apply every row in under a minute and reach a clear pass or fail.');
    setValue('audience', 'CIO, CISO, legal and privacy leads who want controls that do not slow teams down.');
    setValue('context', 'We are rolling out generative AI to sales, support and engineering. Early prompts leaked customer details into drafts and produced claims nobody could trace.');
    setValue('sourceMaterial', 'Known concerns: sensitive customer data, unsupported claims, unclear success criteria, inconsistent formats.');
    setValue('constraints', 'Keep it vendor-neutral. Use plain language instead of legal terms.');
    setValue('outputFormat', 'Markdown table');
    setValue('lengthTarget', '10 rows at most, then a 5-bullet rollout plan');
    setValue('structure', 'Columns: control area, why it matters, pass or fail question, example fix.');
    renderEffortOptions('');
    buildAndScore();
    showToast('Sample prompt loaded.');
  }

  function buildAndScore() {
    var prompt = PromptBuilder.buildPromptFromData(getBuilderData());
    if (!prompt) {
      showToast('Fill in at least the objective first.');
      return;
    }
    $(selectors.finalPrompt).value = prompt;
    updateAnalysis();
  }

  function suggestRole() {
    setValue('role', PromptBuilder.SUGGESTED_ROLES[value('taskType')] || PromptBuilder.SUGGESTED_ROLES.general);
    persistDraft(false);
  }

  function changeModel() {
    renderEffortOptions();
    renderModelAdvice(analyzePrompt($(selectors.finalPrompt).value));
  }

  function downloadFile(filename, text, type) {
    var blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 250);
  }

  async function copyPrompt() {
    var text = $(selectors.finalPrompt).value;
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Prompt copied.');
    } catch (_error) {
      var promptEl = $(selectors.finalPrompt);
      promptEl.focus();
      promptEl.select();
      document.execCommand('copy');
      showToast('Prompt copied using fallback.');
    }
  }

  function updateThemeButton() {
    var theme = document.documentElement.dataset.theme || 'light';
    var button = $(selectors.themeToggle);
    button.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
    button.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
  }

  function toggleTheme() {
    var current = document.documentElement.dataset.theme || 'light';
    var next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('prompt-forge-theme', next);
    updateThemeButton();
  }

  function resetAll() {
    var confirmed = window.confirm('Reset the builder and remove the saved local draft?');
    if (!confirmed) return;
    localStorage.removeItem('prompt-forge-draft');
    $(selectors.form).reset();
    renderEffortOptions('');
    $(selectors.finalPrompt).value = '';
    updateAnalysis();
    showToast('Prompt Forge was reset.');
  }

  function modelForExport(analysis) {
    var settings = PromptModels.settingsFor(selectedTarget(), $(selectors.reasoningEffort).value);
    return { target: settings.target, reasoningEffort: settings.effort, tips: PromptModels.tipsFor(settings.target, analysis) };
  }

  function downloadScoreJson() {
    var analysis = analyzePrompt($(selectors.finalPrompt).value);
    var payload = {
      generatedAt: new Date().toISOString(),
      score: analysis.score,
      label: analysis.label,
      wordCount: analysis.wordCount,
      gates: analysis.gates,
      breakdown: analysis.breakdown,
      penalties: analysis.penalties,
      suggestions: analysis.suggestions,
      model: modelForExport(analysis),
      prompt: $(selectors.finalPrompt).value
    };
    downloadFile('prompt-score.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js').catch(function (error) {
        console.warn('Service worker registration failed', error);
      });
    }
  }

  function setupInstallPrompt() {
    var deferredPrompt = null;
    var installButton = $(selectors.installBtn);
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      deferredPrompt = event;
      installButton.hidden = false;
    });
    installButton.addEventListener('click', async function () {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      installButton.hidden = true;
    });
  }

  function bindEvents() {
    $(selectors.buildPrompt).addEventListener('click', buildAndScore);
    $(selectors.copyPrompt).addEventListener('click', copyPrompt);
    $(selectors.downloadTxt).addEventListener('click', function () {
      downloadFile('prompt.txt', $(selectors.finalPrompt).value || '', 'text/plain;charset=utf-8');
    });
    $(selectors.downloadJson).addEventListener('click', downloadScoreJson);
    $(selectors.loadSample).addEventListener('click', loadSample);
    $(selectors.saveDraft).addEventListener('click', function () { persistDraft(true); });
    $(selectors.resetAll).addEventListener('click', resetAll);
    $(selectors.strictMode).addEventListener('change', updateAnalysis);
    $(selectors.targetModel).addEventListener('change', changeModel);
    $(selectors.reasoningEffort).addEventListener('change', changeModel);
    $(selectors.suggestRole).addEventListener('click', suggestRole);
    $(selectors.themeToggle).addEventListener('click', toggleTheme);
    $(selectors.finalPrompt).addEventListener('input', updateAnalysis);

    all('input, textarea, select').forEach(function (item) {
      item.addEventListener('change', function () { persistDraft(false); });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindEvents();
    renderEffortOptions('');
    updateThemeButton();
    setupInstallPrompt();
    registerServiceWorker();
    if (!restoreDraft()) updateAnalysis();
  });
}());
