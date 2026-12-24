(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    var exports = factory();
    root.SCORING_CONFIG = exports.SCORING_CONFIG;
    root.analyzePrompt = exports.analyzePrompt;
    root.labelForScore = exports.labelForScore;
    root.summaryForScore = exports.summaryForScore;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCORING_CONFIG = {
    thresholds: { excellent: 90, strong: 80, good: 70, needsDetail: 50 },
    // Strict mode blocks copying below this score, or when one of these checks fails. The other
    // checks are advice: patterns miss some good prompts, so they lower the score but never block.
    copyGateThreshold: 60,
    blockingGates: ['goal', 'lean'],
    maxSuggestions: 6,
    vagueTerms: [
      'stuff', 'things', 'good', 'nice', 'better', 'quickly', 'asap', 'simple',
      'robust', 'user friendly', 'best', 'great', 'interesting', 'make it pop',
      'somehow', 'various', 'etc'
    ],
    fillerPhrases: [
      'take a deep breath', 'world-class', 'world class', "world's best", 'best in the world',
      'to the best of your ability', 'very important to my career', 'i will tip you',
      "i'll tip you", 'it is important to note', 'needless to say', 'vast knowledge',
      'as an ai language model', 'unparalleled', 'state-of-the-art', 'cutting-edge',
      'follow the instructions carefully', 'do your best', 'the best possible answer', 'exceeds expectations',
      'real value', 'proven frameworks', 'truly outstanding', 'most brilliant', 'who has ever lived'
    ],
    // Points a prompt can earn. The category maximums add up to 100.
    weights: {
      goal: { max: 30, task: 20, detail: 10 },
      context: { max: 25, first: 15, second: 10 },
      done: { max: 25, definition: 17, checkable: 8 },
      output: { max: 20, format: 12, limits: 8 }
    },
    // Points taken off afterwards. Each entry has a cap, so one habit cannot sink a prompt alone.
    penalties: {
      repetition: { max: 30, perDuplicate: 6, perLoop: 14 },
      contradictions: { max: 50, each: 25 },
      filler: { max: 20, perPhrase: 4, perWordList: 5, perVagueTerm: 2, vagueAllowed: 2 },
      length: { max: 5 }
    },
    // The "lean" gate fails at or above these penalties, and on any contradiction.
    leanGate: { repetition: 12, filler: 12 },
    stuffing: { minCount: 8, minShare: 0.15, fullShare: 0.4 },
    duplicateSimilarity: 0.8,
    // Counts instructions only. Pasted source material and examples are free.
    maxInstructionWords: 1400,
    maxSentencesCompared: 300
  };

  // ---------------------------------------------------------------------------
  // Vocabulary
  // ---------------------------------------------------------------------------

  function toSet(list) {
    var set = Object.create(null);
    list.join(' ').split(/\s+/).forEach(function (word) { if (word) set[word] = true; });
    return set;
  }

  var STOPWORDS = toSet([
    'a an the and or but nor so yet if then else than as at by for from in into of off on onto out over per',
    'to up via with within without about above after again against all also am any are around be because been',
    'before being below between both can could did do does doing down during each either every few further get',
    'got had has have having he her here hers him his how i im id ive it its itself just let lets many may me',
    'might more most much must my neither no not now of once one only other our ours own please same she should',
    'some something anything everything someone such that thats the their theirs them themselves there these they',
    'this those through too two under until us very was we were what when where whether which while who whom',
    'whose why will would you your youre yours yourself dont doesnt cant wont isnt arent it\'s don\'t doesn\'t',
    'can\'t won\'t isn\'t aren\'t you\'re i\'m i\'ve we\'re we\'ve they\'re that\'s let\'s i\'d we\'d i\'ll we\'ll'
  ]);

  // Words that describe prompts instead of the work. A line made only of these says nothing.
  var JARGON = toSet([
    'ai prompt prompts model goal goals objective objectives task tasks mission success criteria criterion',
    'audience audiences stakeholder stakeholders context contexts background information info role persona expert',
    'assistant instruction instructions step steps constraint constraints requirement requirements non-goals',
    'input inputs output outputs format formats formatting json csv yaml xml html markdown table tables schema',
    'structure structured section sections heading headings field fields key keys column columns bullet bullets',
    'tone style voice formal casual example examples few-shot sample samples verify validate check checks',
    'self-check cite cites citation citations source sources evidence uncertain uncertainty edge case cases',
    'privacy quality bar rubric length concise brief detailed clear instead reasoning think thinking'
  ]);

  var MEASURES = toSet([
    'word words sentence sentences paragraph paragraphs page pages character characters token tokens',
    'line lines row rows item items minimum maximum min max least long short'
  ]);

  // Words too general to tell the model anything on their own.
  var GENERIC = toSet([
    'answer answers response responses result results thing work way ways possible kind sort lot really just',
    'new different overall general etc people person part something important creative professional engaging tbd',
    'sure accurate accurately accuracy clear clearly correct useful helpful relevant informative thorough comprehensive',
    'perfect amazing awesome polished compelling well-written high-quality detailed needed necessary'
  ]);

  // A sentence that opens with one of these asks for something. Everything else informs.
  var TASK_VERBS = toSet([
    'act adapt add advise analyse analyze answer apply arrange ask assess assume audit book brainstorm break build',
    'calculate categorize challenge change check choose clean code collect combine compare compile complete compose',
    'compute condense convert correct count create critique cut debug decide define deploy describe design detect',
    'determine develop diagnose divide document draft edit estimate evaluate examine expand explain explore extract',
    'figure fill find fix flag forecast format gather generate give group guide help highlight identify implement',
    'improve inspect interpret investigate invent label list look make map mark merge migrate model modernize name',
    'optimize order organize outline paraphrase parse pick pitch plan point practice predict prepare present',
    'prioritize produce proofread propose provide pull put quiz rank rate read recommend reconcile record redesign',
    'reduce refactor remove rename reorganize rephrase replace reply report research respond restructure return',
    'review revise reword rewrite role-play run scan schedule score search select separate set share shorten show',
    'simplify sketch solve sort spot split suggest summarise summarize synthesize tag teach tell test tighten trace',
    'transcribe transform translate trim troubleshoot turn update upgrade validate verify walk work write'
  ]);
  // Openers that set a rule for the answer but are not a task by themselves.
  var RULE_VERBS = toSet([
    'aim always avoid be begin cite close consider cover do don\'t dont ensure end exclude finish focus have ignore',
    'include keep leave let limit match mention never no not note omit only open preserve prefer quote round say skip',
    'start state stay stick stop treat use wait'
  ]);

  var CHANGES_EXISTING = /\b(correct|condense|convert|edit|fix|paraphrase|proofread|refactor|rephrase|reword|rewrite|shorten|simplify|tighten|translate|trim|turn|update)\b/i;
  var OUTPUT_VERBS = /\b(return|returns|give|provide|respond|reply|output|write|format|present|produce|deliver|create|list|include|answer|make|draft|state|report|use|show)\b/i;
  var FORMAT_NOUNS = /\b(json|csv|yaml|xml|html|markdown|tables?|bullets?|bullet points?|bulleted|numbered|list|checklist|e-?mail|memo|report|paragraphs?|sections?|columns?|headings?|code block|diff|patch|slides?|outline|template|one-pager|prose)\b/i;
  // Things people ask for by name. Naming one already says what the answer looks like.
  var DELIVERABLES = /\b(agenda|article|bio|formula|blog post|brief|caption|chart|comparison|cover letter|description|e-?mails?|essay|explanation|faqs?|function|guide|headlines?|ideas|invite|invitation|itinerary|job (ad|post)|letter|list|memo|menu|message|newsletter|note|notes|options|outline|pitch|plan|poem|policy|post|proposal|query|questions|ranking|recipes?|reply|report|resume|review|schedule|script|slides?|speech|spreadsheet|statement|story|summary|table|talk|taglines?|template|text|timeline|titles?|toast|tweet)\b/i;
  var AS_FORMAT = /\b(in|as|into) ((a|an|one|two|three|four|five|\d+) )?([a-z-]+ )?(json|csv|yaml|xml|html|markdown|table|bullets?|bullet points?|list|checklist|e-?mail|memo|outline|slides?|paragraphs?|sentences?)\b/i;
  var NUMBER = '(\\d[\\d,.]*|one|two|three|four|five|six|seven|eight|nine|ten|twelve|a dozen|a couple of|a few|a single|a full)';
  var UNIT = '(words?|sentences?|paragraphs?|pages?|characters?|tokens?|lines?|rows?|items?|bullets?|bullet points?|steps?|minutes?)';
  var COUNTABLE = '(words?|sentences?|paragraphs?|pages?|characters?|tokens?|lines?|rows?|items?|bullets?|steps?|sections?|columns?|points?|ideas?|options?|examples?|questions?|tips?|reasons?|parts?|slides?|versions?|choices?|suggestions?|names?|headlines?|titles?|recipes?|meals?|dinners?|exercises?|risks?|things?)';
  var COUNTED = new RegExp('\\b' + NUMBER + '[\\s-]+([a-z-]+\\s+){0,2}' + COUNTABLE + '\\b', 'i');
  // Nobody measures anything but writing in paragraphs, so this is about the answer wherever it stands.
  var WRITTEN_LENGTH = new RegExp('\\b' + NUMBER + '[\\s-]+([a-z-]+\\s+){0,2}(sentences?|paragraphs?|bullets?|bullet points?)\\b|\\b(about|around|roughly|under|max|maximum|at most) \\d+ words\\b', 'i');
  // A figure the result has to reach, such as "under 5 seconds", "within $400" or "95% of cases".
  var TARGET = /\b(under|below|within|at most|at least|up to|no (more|less|fewer|later) than|less than|more than|fewer than|max(imum)?( of)?|min(imum)?( of)?|by|before|over|exactly|per)\s+[$\u20ac\u00a3]?\d|\b\d[\d.,]*\s*(%|percent\b)|[$\u20ac\u00a3]\d[\d.,]*\s+(or less|max|maximum|budget|limit)/i;
  var SHORTNESS = /\b(concise|concisely|brief|briefly|short|one[- ]page|(don't|do not) pad|no longer than)\b/i;

  var SECTION_NAMES = [
    ['role', /^(ai )?(role|persona|identity)( or expertise)?$/],
    ['goal', /^((your|primary|main) )?(objective|goal|task|mission|purpose|request)s?$/],
    ['done', /^(success( criteria| looks like)?|definition of done|done( when)?|acceptance criteria|quality bar|rubric)$/],
    ['audience', /^(target )?(audience|stakeholders?|readers?)( or stakeholders?)?$/],
    ['context', /^(context|background( context| information)?|situation|assumptions)$/],
    ['instructions', /^(instructions?|steps|requirements|approach|process|rules|guidelines)$/],
    ['constraints', /^(constraints?( and non goals)?|non goals|scope|out of scope|boundaries)$/],
    ['preferred', /^(preferred behaviou?r|positive guidance)$/],
    ['output', /^((desired |expected )?(output|response)( format| contract)?|format|deliverables?|(required )?structure|columns|fields|schema|json schema|keys)$/],
    ['length', /^length( target)?$/],
    ['tone', /^(tone( and style)?|style|voice)$/],
    ['examples', /^((good |bad )?examples?( (row|input|output|question|answer))?|few shot( examples?)?|samples?)$/],
    ['checks', /^(quality checks?|self check|verification|before you finish|checks?)$/],
    ['settings', /^(suggested )?model settings$/],
    ['material', /^(source( material| text)?|input( data)?|data|documents?|transcript|notes|content|text|diff|code|article|emails?)$/]
  ];

  // Text in these sections describes the work, so it can hold the goal or background.
  var PROSE_SECTIONS = { none: true, goal: true, context: true, instructions: true, preferred: true };

  // ---------------------------------------------------------------------------
  // Reading the prompt
  // ---------------------------------------------------------------------------

  function sectionFor(name) {
    var clean = String(name || '').toLowerCase()
      .replace(/_\d+$/, '')
      .replace(/[*`#]/g, '')
      .replace(/[_-]+/g, ' ')
      .replace(/[:\s]+$/, '')
      .trim();
    for (var i = 0; i < SECTION_NAMES.length; i++) {
      if (SECTION_NAMES[i][1].test(clean)) return SECTION_NAMES[i][0];
    }
    return null;
  }

  function words(text) {
    return (String(text).toLowerCase().replace(/[\u2018\u2019]/g, "'").match(/[a-z0-9\u00c0-\uffff][a-z0-9\u00c0-\uffff'-]*/g) || []);
  }

  function describe(text, section) {
    var tokens = words(text);
    var content = tokens.filter(function (word) { return word.length > 1 && !STOPWORDS[word]; });
    var jargon = content.filter(function (word) { return JARGON[word]; }).length;
    var specific = unique(content.filter(function (word) {
      return !JARGON[word] && !MEASURES[word] && !GENERIC[word] && !/^\d/.test(word) && !isVague(word);
    }));
    var stopShare = tokens.length ? (tokens.length - content.length) / tokens.length : 0;
    return {
      text: text,
      section: section || 'none',
      words: tokens.length,
      content: content,
      specific: specific,
      // A run of prompt vocabulary with no grammar, such as "goal criteria audience tone schema".
      isWordList: content.length >= 4 && jargon / content.length >= 0.6 && stopShare < 0.3 && !(TASK_VERBS[tokens[0]] && !JARGON[tokens[0]])
    };
  }

  function unique(list) {
    var seen = Object.create(null);
    return list.filter(function (item) {
      if (seen[item]) return false;
      seen[item] = true;
      return true;
    });
  }

  function isVague(word) {
    return SCORING_CONFIG.vagueTerms.indexOf(word) !== -1;
  }

  function splitSentences(line) {
    return line
      .replace(/([.!?])["')\]]?\s+(?=[A-Z0-9"'(])/g, '$&\n')
      // People often type without capitals. Short words are left alone because of "e.g." and "vs."
      .replace(/([a-z0-9]{3,}[.]|[!?])\s+(?=[a-z])/g, '$&\n')
      .split('\n')
      .map(function (part) { return part.trim().replace(/^([-*\u2022]|\d+[.)])\s+/, ''); })
      .filter(function (part) { return /[a-z\u00c0-\uffff]/i.test(part); });
  }

  // Splits a prompt into instruction sentences, pasted material and examples, so that a long
  // document or a deliberately repetitive example is never judged as if it were an instruction.
  function readPrompt(text) {
    var out = { sentences: [], material: [], examples: [], headings: 0, tags: 0, fences: 0, firstMaterialAt: -1 };

    function addMaterial(body, section) {
      if (!body.trim()) return;
      if (section === 'examples') {
        out.examples.push(body);
        return;
      }
      if (out.firstMaterialAt < 0) out.firstMaterialAt = out.sentences.length;
      out.material.push(body);
    }

    function addText(line, section) {
      if (section === 'examples' || section === 'material') {
        addMaterial(line, section);
        return section;
      }
      // "Input: ..." at the start of a line makes the whole line source material.
      var source = /^\s*(?:[-*]\s+)?\**([a-z][a-z /-]{2,40}?)\**\s*:\**\s*(\S.*)$/i.exec(line);
      if (source && sectionFor(source[1]) === 'material') {
        addMaterial(source[2], 'material');
        return section;
      }
      splitSentences(line).forEach(function (sentence) {
        var label = /^\**([a-z][a-z /-]{2,40}?)\**\s*:\**\s*(.*)$/i.exec(sentence);
        var known = label ? sectionFor(label[1]) : null;
        if (!known) {
          out.sentences.push(describe(sentence, section));
        } else if (!label[2]) {
          section = known;
        } else if (known === 'examples') {
          addMaterial(label[2], known);
        } else {
          out.sentences.push(describe(label[2], known === 'material' ? section : known));
        }
      });
      return section;
    }

    function walk(body, startSection) {
      var lines = body.split('\n');
      var section = startSection;
      var sectionHasText = false;
      var i = 0;
      while (i < lines.length) {
        var line = lines[i];
        var end;

        var inlineQuote = /^\s*"{3}(.+?)"{3}\s*$/.exec(line);
        if (inlineQuote) {
          out.fences++;
          addMaterial(inlineQuote[1], section);
          i++;
          continue;
        }

        var fence = /^\s*(`{3,}|~{3,}|"{3,})/.exec(line);
        if (fence) {
          end = findFenceEnd(lines, i + 1, fence[1]);
          if (end > 0) {
            var fenced = lines.slice(i + 1, end).join('\n');
            out.fences++;
            // The builder's "triple-quoted context" style quotes the background, which is still prose.
            if (section === 'context' && fence[1][0] === '"') walk(fenced, section);
            else addMaterial(fenced, section);
            // A fence straight under "Source material" is all of it, so what follows is a new part.
            if (section === 'material' && !sectionHasText) section = null;
            sectionHasText = true;
            i = end + 1;
            continue;
          }
        }

        var tag = /^\s*<([a-z][\w-]*)(?:\s[^<>]*)?>/i.exec(line);
        if (tag) {
          var rest = [line.slice(tag[0].length)].concat(lines.slice(i + 1)).join('\n');
          var close = rest.toLowerCase().indexOf('</' + tag[1].toLowerCase() + '>');
          if (close >= 0) {
            var inner = rest.slice(0, close);
            // Tags inside source material or examples belong to it, whatever they are called.
            var named = section === 'examples' || section === 'material' ? section : (sectionFor(tag[1]) || 'material');
            out.tags++;
            if (named === 'material' || named === 'examples') addMaterial(inner, named);
            else walk(inner, named);
            lines = rest.slice(close + tag[1].length + 3).split('\n');
            i = 0;
            continue;
          }
        }

        var heading = /^\s{0,3}#{1,6}\s+(.+)$/.exec(line);
        if (heading) {
          out.headings++;
          section = sectionFor(heading[1]);
          sectionHasText = false;
        } else {
          var next = addText(line, section);
          sectionHasText = next === section && (sectionHasText || Boolean(line.trim()));
          section = next;
        }
        i++;
      }
    }

    walk(text.replace(/\r\n?/g, '\n').replace(/[\u2018\u2019]/g, "'"), null);
    return out;
  }

  function findFenceEnd(lines, from, fence) {
    for (var i = from; i < lines.length; i++) {
      var match = /^\s*(`{3,}|~{3,}|"{3,})\s*$/.exec(lines[i]);
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length) return i;
    }
    return -1;
  }

  // ---------------------------------------------------------------------------
  // What the prompt says
  // ---------------------------------------------------------------------------

  var LEAD_IN = /^(?:(?:please|now|then|first|second|next|finally|lastly|also|and|but|or|so|ok|okay|hi|hello|hey|always)[, ]+)+/i;
  var REQUEST = /^(?:you (?:will|should|need to)|(?:your|the|my|our) (?:task|goal|job|objective|aim) is(?: for you)? to|(?:i|we)(?:'d| would) (?:like|love)(?: you)?(?: to)?|(?:i|we) (?:want|need)(?: you)?(?: to)?|(?:i'm|i am|we're|we are) (?:looking for|trying to)|help (?:me|us)(?: to| with)?|(?:can|could|would|will) you(?: please)?(?: help me(?: to| with)?)?)\s+/i;
  var QUESTION_WORD = /^(?:what|what's|which|who|who's|how|how's|why|when|where|is|are|do|does|did|can|could|should|would|will)\b/i;
  // "It should cite sources" and "They need to know the deadline" set requirements in plain statements.
  var STATED_RULE = /^(?:it|this|that|they|these|you|there|everything|nothing|(?:the|each|every|all|any) [\w' -]{2,40}?)\s+(?:really |always |also |still )?(?:should|must|needs?|has to|have to|can't|cannot|can only|shouldn't|mustn't|wants?)\b/i;
  var EXCLUDES = /\b(without|leave out|leaving out|leave (it|them|that) out|skip|avoid|exclude|omit|don't|do not|never|no|not|only|nothing|except)\b/i;

  // Sorts a sentence into what it does: asks a question, asks for work, sets a rule, or informs.
  function kindOf(sentence) {
    var text = sentence.text.replace(/[\u2018\u2019]/g, "'").replace(LEAD_IN, '');
    var opener = words(text)[0] || '';
    if (/\?["')]*$/.test(text) && (QUESTION_WORD.test(text) || !REQUEST.test(text))) {
      return REQUEST.test(text) ? 'task' : 'question';
    }
    if (REQUEST.test(text) || TASK_VERBS[opener]) return 'task';
    // "Column B has dates, and I need one formula that..." asks halfway through the sentence.
    if (text.split(/[,;]\s+|\s+(?:and|but|so)\s+/i).slice(1).some(function (part) { return REQUEST.test(part.replace(LEAD_IN, '')); })) return 'task';
    // "A polite letter to the landlord that..." names the work without a verb.
    if (/^(?:a|an|one|two|three)\s/i.test(text) && DELIVERABLES.test(text.split(/\s+/).slice(0, 7).join(' '))) return 'task';
    // "Using only the notes below, write a summary" puts the verb after the first comma.
    if (/^(?:using|based on|given|from|with|as|for|in|after|before|when|if|working)\b/i.test(text) && text.split(/,\s+/).slice(1).some(function (part) {
      return TASK_VERBS[words(part.replace(LEAD_IN, ''))[0]];
    })) return 'task';
    if (RULE_VERBS[opener] || STATED_RULE.test(text)) return 'rule';
    if (/^(you are|you're|act as)\b/i.test(text)) return 'role';
    return 'fact';
  }

  function subjectOf(sentence) {
    var text = sentence.text.replace(/[\u2018\u2019]/g, "'").replace(LEAD_IN, '').replace(REQUEST, '');
    var opener = words(text)[0];
    return sentence.specific.filter(function (word) { return word !== opener || !TASK_VERBS[word]; });
  }

  function isUsable(sentence) {
    return !sentence.isWordList && sentence.section !== 'role' && sentence.section !== 'settings';
  }

  function readGoal(sentences) {
    var best = null;
    sentences.forEach(function (sentence) {
      if (!isUsable(sentence) || !PROSE_SECTIONS[sentence.section]) return;
      var kind = kindOf(sentence);
      var subject = subjectOf(sentence).length;
      var asks = kind === 'task' || (kind === 'question' && subject >= 2) || (sentence.section === 'goal' && subject >= 2);
      if (!asks || subject < 1) return;
      if (!best || subject > best.subject) best = { sentence: sentence, subject: subject };
    });
    var detail = Boolean(best) && (best.subject >= 4 ||
      (best.subject >= 2 && /\b(so (that|we|i|they|the|it)|because|in order to|that|who|which|to help|for (a|an|our|my|the)|on|with|without)\b/i.test(best.sentence.text)));
    return { task: Boolean(best), detail: detail, sentence: best ? best.sentence : null };
  }

  function specificIn(sentences, section) {
    var all = [];
    sentences.forEach(function (sentence) {
      if (sentence.section === section && !sentence.isWordList) all = all.concat(sentence.specific);
    });
    return unique(all).length;
  }

  // Background is whatever informs instead of asking: plain statements, and the "who missed the call"
  // or "because it is closed" parts of a request.
  function readContext(sentences, parsed) {
    var facts = [];
    var audience = specificIn(sentences, 'audience') >= 1;
    var attached = false;
    sentences.forEach(function (sentence) {
      if (/\b(attached|pasted|(shown|given|provided|listed) (below|above|here)|(text|notes|data|code|document|email|transcript) (below|above))\b/i.test(sentence.text)) attached = true;
      if (!isUsable(sentence) || !PROSE_SECTIONS[sentence.section]) return;
      var kind = kindOf(sentence);
      if (kind === 'fact') {
        facts = facts.concat(sentence.specific);
      } else if (kind !== 'role') {
        var aside = /\b(?:who|which|that|because|since|after|where|while)\s+(.+)$/i.exec(sentence.text) ||
          /[,;:]\s+((?:we|i|i've|we've|they|he|she|my|our|it's)\b.+)$/i.exec(sentence.text);
        if (aside) facts = facts.concat(describe(aside[1]).specific);
      }
      if (kind !== 'fact' && namesReader(sentence.text)) audience = true;
    });
    return {
      background: unique(facts).length >= 4 || specificIn(sentences, 'context') >= 4,
      inputs: parsed.material.length > 0 || attached,
      audience: audience
    };
  }

  // "for our sales team", "to my landlord", "aimed at beginners": who or what the answer is for.
  function namesReader(text) {
    var match = /\b(?:for|to|aimed at|written for) (?:a|an|our|my|the|new|busy|some|all|non-technical) ((?:[\w'-]+\s*){1,4})/i.exec(text) ||
      /\b(?:for|aimed at) ((?:[\w-]+ ){0,2}(?:beginners|executives|engineers|developers|students|customers|readers|parents|patients|teams|leaders|clients|kids|children|users|managers|analysts|freelancers))\b/i.exec(text);
    return Boolean(match) && describe(match[1]).specific.length >= 1;
  }

  // Everything the answer can be held to: limits, targets, exclusions and things it has to contain.
  function readRequirements(sentences, goalSentence) {
    var found = { content: [], limit: false, target: false, each: false, excludes: false, question: false, written: false };
    var seen = Object.create(null);

    function addContent(text, minimum) {
      var clause = describe(text);
      if (clause.specific.length < (minimum || 1)) return;
      var key = clause.specific.map(stem).sort().join(' ');
      if (seen[key]) return;
      seen[key] = true;
      found.content.push(text);
    }

    sentences.forEach(function (sentence) {
      if (!isUsable(sentence) || sentence.section === 'audience' || sentence.section === 'context') return;
      var kind = kindOf(sentence);
      var text = sentence.text;
      if (kind === 'role') return;
      // A question this specific says for itself when it has been answered.
      if (kind === 'question' && subjectOf(sentence).length >= 5) found.question = true;
      if (kind !== 'fact' || sentence.section !== 'none') {
        if (COUNTED.test(text) || SHORTNESS.test(text) || sentence.section === 'length') found.limit = true;
        if (TARGET.test(text)) found.target = true;
        if (/\b(each|every)\b/i.test(text)) found.each = true;
      } else if (/(^|[,;] )(no|under|max|within|only)\b/i.test(text) || (COUNTED.test(text) && /\b(max|maximum|at most|or (less|fewer)|only|per|total)\b/i.test(text))) {
        // Notes such as "Two adults, no nuts, under 30 minutes each".
        found.limit = true;
      }
      if (WRITTEN_LENGTH.test(text)) found.limit = found.written = true;

      var clauses = text.split(/[,;:]\s+|\s+(?:and|but|then|so)\s+|\s+[\u2013\u2014-]\s+/i);
      clauses.forEach(function (clause, index) {
        var bare = clause.replace(/[\u2018\u2019]/g, "'").replace(LEAD_IN, '');
        var opener = words(bare)[0] || '';
        var isMainTask = sentence === goalSentence && index === 0;
        if (isMainTask) {
          var extra = /\b(?:with|without|including|covering|containing|using|that (?:includes?|covers?|explains?|shows?|lists?|names?))\s+(.+)$/i.exec(bare);
          if (extra) addContent(extra[1]);
          return;
        }
        if (sentence.section === 'constraints' || sentence.section === 'preferred' || sentence.section === 'checks') addContent(bare);
        else if (TASK_VERBS[opener] || RULE_VERBS[opener] || STATED_RULE.test(bare)) addContent(bare);
        else if (QUESTION_WORD.test(bare) && kind !== 'fact') addContent(bare);
        else if (kind === 'rule' && index > 0) addContent(bare);
      });
      if (kind !== 'fact' && EXCLUDES.test(text) && sentence.specific.length) found.excludes = true;
    });
    return found;
  }

  var DONE_PHRASE = /\b(done|finished|complete)\s+(when|once|if)\b|\bsuccess (looks like|means|is when)\b|\b(succeeds?|successful) (when|if)\b|\bacceptance criteria\b|\bmust satisfy\b|\ba (good|great|useful|successful|strong) (answer|result|response|draft|review|report|summary|output)\b/i;

  // A finish line is either stated outright or implied by requirements someone could tick off.
  function readDone(sentences, requirements, hasContext) {
    var stated = sentences.filter(function (sentence) {
      if (sentence.isWordList) return false;
      if (sentence.section !== 'done' && !DONE_PHRASE.test(sentence.text)) return false;
      return sentence.specific.length >= 2 || COUNTED.test(sentence.text);
    });
    var content = requirements.content.length;
    var measured = requirements.limit || requirements.target;
    var implied = content >= 2 || (content >= 1 && (measured || requirements.excludes)) || (measured && hasContext) || requirements.question;
    return {
      definition: stated.length > 0 || implied,
      checkable: (implied && (measured || requirements.each || content >= 3)) || stated.some(function (sentence) {
        return /\d|\b(every|each|all|none|no|zero|only|at least|at most|without|pass|passes|passing|can|could|before|exactly|match|matches|nothing|states?|names|lists|includes?|covers?)\b/i.test(sentence.text);
      })
    };
  }

  function readOutput(sentences, requirements, inputs) {
    var usable = sentences.filter(isUsable);
    var format = requirements.content.length >= 2 || requirements.question || requirements.written || usable.some(function (sentence) {
      var kind = kindOf(sentence);
      if (sentence.section === 'output') return sentence.specific.length > 0 || FORMAT_NOUNS.test(sentence.text) || COUNTED.test(sentence.text);
      if (AS_FORMAT.test(sentence.text)) return true;
      if (kind === 'fact') return false;
      return (OUTPUT_VERBS.test(sentence.text) && FORMAT_NOUNS.test(sentence.text)) ||
        (kind === 'task' && (DELIVERABLES.test(sentence.text) || (inputs && CHANGES_EXISTING.test(sentence.text)))) ||
        /\bfor (each|every)\b/i.test(sentence.text);
    });
    var limits = requirements.limit || requirements.target || Boolean(requirements.excludes) || usable.some(function (sentence) {
      return /\b(columns?|keys?|fields?|sections?)\s*(:|are|named|called)/i.test(sentence.text) ||
        /\bif (you (find|have)|there (are|is|'s)|nothing|no|none)\b.*\b(say|return|write|use|state|leave)\b|\bnull (for|when|if)\b/i.test(sentence.text);
    });
    return { format: format, limits: limits };
  }

  // Good enough to see that "table" and "tables", or "accurate" and "accuracy", are the same idea.
  function stem(word) {
    var base = word.replace(/'s$/, '').replace(/ies$/, 'y').replace(/(es|s)$/, '');
    return base.length > 7 ? base.slice(0, 6) : base;
  }

  // ---------------------------------------------------------------------------
  // What gets in the way
  // ---------------------------------------------------------------------------

  function findRepetition(sentences) {
    var config = SCORING_CONFIG.penalties.repetition;
    var duplicates = [];
    var compared = sentences.filter(function (sentence) { return unique(sentence.content).length >= 3; })
      .slice(0, SCORING_CONFIG.maxSentencesCompared)
      .map(function (sentence) { return { text: sentence.text, set: unique(sentence.content) }; });

    compared.forEach(function (sentence, index) {
      for (var i = 0; i < index; i++) {
        if (similarity(sentence.set, compared[i].set) >= SCORING_CONFIG.duplicateSimilarity) {
          duplicates.push(sentence.text);
          return;
        }
      }
    });

    // Short reminders such as "Be accurate. Always be accurate." count from the third time on.
    var reminders = Object.create(null);
    sentences.forEach(function (sentence) {
      if (sentence.words > 7 || sentence.section === 'done') return;
      var reminded = unique(sentence.content.filter(function (word) {
        return !TASK_VERBS[word] && !RULE_VERBS[word] && !/^(sure|important|very|really)$/.test(word);
      }).map(stem));
      if (reminded.length !== 1) return;
      reminders[reminded[0]] = (reminders[reminded[0]] || 0) + 1;
      if (reminders[reminded[0]] > 2) duplicates.push(sentence.text);
    });

    var loops = sentences.filter(function (sentence) {
      return sentence.content.length >= 12 && unique(sentence.content).length / sentence.content.length < 0.5;
    });

    var counts = Object.create(null);
    var total = 0;
    var top = '';
    sentences.forEach(function (sentence) {
      sentence.content.forEach(function (word) {
        total++;
        counts[word] = (counts[word] || 0) + 1;
        if (!top || counts[word] > counts[top]) top = word;
      });
    });
    var stuffing = SCORING_CONFIG.stuffing;
    var share = total ? counts[top] / total : 0;
    var stuffed = Boolean(top) && counts[top] >= stuffing.minCount && share >= stuffing.minShare;
    if (loops.length && !stuffed) duplicates.push(loops[0].text);
    var points = duplicates.length * config.perDuplicate + (loops.length && !stuffed ? config.perLoop : 0) +
      (stuffed ? Math.round(config.max * Math.min(1, share / stuffing.fullShare)) : 0);
    return {
      points: Math.min(config.max, points),
      duplicates: duplicates,
      stuffedWord: stuffed ? top : '',
      stuffedCount: stuffed ? counts[top] : 0
    };
  }

  function similarity(a, b) {
    var lookup = Object.create(null);
    b.forEach(function (word) { lookup[word] = true; });
    var shared = a.filter(function (word) { return lookup[word]; }).length;
    return shared / (a.length + b.length - shared);
  }

  function snippet(text) {
    var clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > 60 ? clean.slice(0, 57).trim() + '...' : clean;
  }

  // Limits on one part of the answer do not clash with limits on the whole.
  var PART_OF_ANSWER = /\b(each|every|per|summary|title|headline|abstract|intro|introduction|section|subject line|caption|conclusion)\b/i;
  var CONDITIONAL = /\b(if|when|unless|except|until|in the|for the|inside|outside)\b/i;

  // Working rules that cannot both hold.
  var OPPOSITES = [
    {
      one: /\b(don't|do not|never|without) (stop to |stopping to )?(ask|asking|check|checking)( me| us| any| for)?\b|\bno (clarifying |follow-up )?questions\b/i,
      other: /^(?:(?!\b(don't|do not|never|without)\b).)*\b(ask me|check with me|wait for my|until i('ve| have)? (approve|confirm|repl)|ask (clarifying |follow-up )?questions)/i,
      fix: 'Decide whether it should stop to ask you.'
    },
    {
      one: /\b(only|solely|just) (use |using |on |from )*(the|this|these|my) ([\w-]+ ){0,2}(article|text|document|notes|report|sources?|material|data|transcript)\b|\bno (outside|external|other) (knowledge|sources?|information|research)\b/i,
      other: /^(?:(?!\b(don't|do not|never|without|avoid|no|not)\b).)*\b(from|cite|add|find|use|include) ([\w-]+ ){0,3}(other|outside|external|additional) (sources?|studies|articles|research|websites|statistics)\b|^(?:(?!\b(don't|do not|never|without|avoid|no|not)\b).)*\b(search|browse) the web\b/i,
      fix: 'Decide whether outside sources are allowed.'
    }
  ];

  // Rough sizes, so that "one sentence" and "at least 500 words" can be compared.
  var MOST_WORDS = { word: 1, sentence: 50, paragraph: 250, page: 800 };
  var FEWEST_WORDS = { word: 1, sentence: 4, paragraph: 25, page: 150 };
  var NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, 'a single': 1, 'a dozen': 12, 'a couple of': 2, 'a few': 3, 'a full': 1 };

  function readSizes(sentence) {
    var pattern = new RegExp('\\b(under|below|at most|no more than|no longer than|up to|fewer than|less than|within|maximum(?: of)?|max|over|above|at least|no (?:less|fewer) than|more than|minimum(?: of)?|min|exactly|to)?\\s*' + NUMBER + '[\\s-]+' + UNIT + '\\b(?:\\s+(maximum|max|minimum|min|or (?:less|fewer|more)))?', 'gi');
    var sizes = [];
    var match;
    while ((match = pattern.exec(sentence.text))) {
      var before = (match[1] || '').toLowerCase();
      var after = (match[4] || '').toLowerCase();
      var value = NUMBER_WORDS[match[2].toLowerCase()] || Number(match[2].replace(/,/g, ''));
      var isMost = /^(under|below|at most|no more|no longer|up to|fewer|less|within|max)/.test(before) || /^(max|or less|or fewer)/.test(after);
      var isLeast = /^(over|above|at least|no less|no fewer|more|min)/.test(before) || /^(min|or more)/.test(after);
      sizes.push({
        text: match[0].trim(),
        // The words around the figure show whether it limits one part or the whole answer.
        nearby: sentence.text.slice(Math.max(0, match.index - 25), match.index + match[0].length + 14).replace(/^\S*\s|\s\S*$/g, ''),
        value: value,
        unit: match[3].toLowerCase().replace(/^bullet points?$/, 'bullet').replace(/s$/, ''),
        most: isMost || !isLeast,
        least: isLeast || !isMost
      });
    }
    return sizes;
  }

  function findContradictions(sentences) {
    var found = [];
    var highest = {};
    var lowest = {};

    function keep(store, unit, value, size, better) {
      if (!store[unit] || better(value, store[unit].value)) store[unit] = { value: value, text: size.text };
    }
    function smaller(a, b) { return a < b; }
    function larger(a, b) { return a > b; }

    sentences.forEach(function (sentence) {
      if ((kindOf(sentence) === 'fact' && sentence.section === 'none' && !/\b(under|at most|no more than|max|maximum)\b/i.test(sentence.text)) || sentence.section === 'context') return;
      readSizes(sentence).forEach(function (size) {
        if (PART_OF_ANSWER.test(size.nearby)) return;
        var inWords = Object.prototype.hasOwnProperty.call(MOST_WORDS, size.unit);
        var unit = inWords ? 'word' : size.unit;
        if (unit === 'minute') return;
        if (size.most) keep(highest, unit, size.value * (inWords ? MOST_WORDS[size.unit] : 1), size, smaller);
        if (size.least) keep(lowest, unit, size.value * (inWords ? FEWEST_WORDS[size.unit] : 1), size, larger);
      });
    });

    Object.keys(highest).forEach(function (unit) {
      if (lowest[unit] && lowest[unit].value > highest[unit].value) {
        found.push('Two length limits disagree: "' + highest[unit].text + '" and "' + lowest[unit].text + '". Keep one.');
      }
    });

    var exclusive = {};
    sentences.forEach(function (sentence) {
      if (/\bnot only\b/i.test(sentence.text)) return;
      var match = /\b(json|csv|yaml|xml|html|markdown table|table|prose|bullets?|bullet points?|plain text)\s+only\b/i.exec(sentence.text) ||
        /\b(json|csv|yaml|xml|html|markdown table|table|prose|bullets?|bullet points?|plain text)\b[^.]{0,20}\b(?:and )?nothing else\b/i.exec(sentence.text) ||
        /\bnothing but (?:a |an )?(?:valid |plain |raw )?(json|csv|yaml|xml|html|markdown table|table|prose|bullets?|bullet points?|plain text)\b/i.exec(sentence.text) ||
        /\b(?:return|respond|reply|answer|output)\b[^.]{0,30}\bonly\b[^.]{0,20}?\b(json|csv|yaml|xml|html|markdown table|table|prose|bullets?|bullet points?|plain text)\b/i.exec(sentence.text);
      if (!match) return;
      var kind = match[1].toLowerCase().replace('markdown ', '').replace(/^bullet.*/, 'bullets');
      exclusive[kind] = match[1];
    });
    var kinds = Object.keys(exclusive);
    if (kinds.length > 1) {
      found.push('The answer cannot be only ' + exclusive[kinds[0]] + ' and only ' + exclusive[kinds[1]] + '. Pick one format.');
    } else if (kinds.length === 1) {
      sentences.some(function (sentence) {
        if (CONDITIONAL.test(sentence.text) || /\bonly\b/i.test(sentence.text)) return false;
        var other = /\b(?:include|add|write|give|provide|return|insert|put|lay|show|start|begin|open|end|finish|close)\b(?: [\w-]+){0,5} (json|csv|yaml|xml|html|tables?|bullets?|bullet points?|paragraphs?|prose)\b/i.exec(sentence.text);
        var kind = other ? other[1].toLowerCase().replace(/^bullet.*/, 'bullets').replace(/^tables$/, 'table') : '';
        if (!kind || kind === kinds[0]) return false;
        found.push('One line wants only ' + exclusive[kinds[0]] + ' and another asks for ' + other[1] + '. Pick one format.');
        return true;
      });
    }

    var short = first(sentences, /\b(be (very |extremely )?(brief|concise)|(keep|make) (it|this|things|the (answer|response|reply)) (very |really |super |extremely )?(brief|short|concise)|as (short|brief) as possible|length: (brief|short)|(one|a single) (sentence|line|word)( only)?)\b/i);
    var long = first(sentences, /\b(exhaustive|exhaustively|as (much|many) details? as possible|as (detailed|long|thorough) as possible|in (great|full|extreme) detail|(extremely|very|highly|super) (detailed|thorough|long|in-depth)|leave nothing out|(don't|do not) leave anything out|every (possible|single) detail)\b/i);
    if (short && long && !PART_OF_ANSWER.test(short.text) && kindOf(short) !== 'fact' && kindOf(long) !== 'fact') {
      found.push('The prompt asks for a short answer ("' + snippet(short.text) + '") and an exhaustive one ("' + snippet(long.text) + '"). Say which matters more.');
    }

    if (!short && long && kindOf(long) !== 'fact' && highest.word && highest.word.value <= 100) {
      found.push('"' + snippet(long.text) + '" cannot fit in "' + highest.word.text + '". Say which matters more.');
    }

    OPPOSITES.forEach(function (pair) {
      var one = first(sentences, pair.one);
      var other = one && first(sentences.filter(function (sentence) { return sentence !== one; }), pair.other);
      if (one && other) found.push('One line says "' + snippet(one.text) + '" and another says "' + snippet(other.text) + '". ' + pair.fix);
    });

    var toneLines = sentences.filter(function (sentence) {
      return (sentence.section === 'tone' || /\b(tone|style|voice|sound|write|draft|be|keep)\b/i.test(sentence.text)) &&
        kindOf(sentence) !== 'fact' &&
        !/\b(not|avoid|nor|instead|rather|between|never|than|don't)\b/i.test(sentence.text);
    });
    if (first(toneLines, /\bformal\b/i) && first(toneLines, /\b(casual|informal|conversational|slang|chatty)\b/i)) {
      found.push('The tone is both formal and casual. Choose the one your reader expects.');
    }

    if (!found.length || found[found.length - 1].indexOf('The tone') !== 0) {
      var serious = first(toneLines, /\b(formal|serious|strictly business|neutral)\b/i);
      var joking = first(toneLines.concat(sentences.filter(function (sentence) { return /^(?:make|let|add|crack)\b/i.test(sentence.text); })), /\b(funny|hilarious|sarcastic|jokey|silly|playful|jokes)\b/i);
      if (serious && joking && serious !== joking) found.push('The tone is both serious and joking. Choose the one your reader expects.');
    }

    var asked = [];
    var banned = [];
    sentences.forEach(function (sentence) {
      if (sentence.section === 'context' || CONDITIONAL.test(sentence.text)) return;
      sentence.text.replace(/[\u2018\u2019]/g, "'").split(/[,;]\s+|\s+(?:and|but|then)\s+/i).forEach(function (part) {
        var clause = part.replace(LEAD_IN, '').replace(/^make sure (to |you )?/i, '');
        var no = /^(?:do not|don't|never|avoid|no|without)\s+(.+)$/i.exec(clause);
        var yes = no ? null : /^(?:use|include|add|mention|give|show|ask|cite|provide|insert|put)\s+(.+)$/i.exec(clause);
        if (no) banned.push({ text: clause, about: aboutOf(no[1]) });
        else if (yes) asked.push({ text: clause, about: aboutOf(yes[1]) });
      });
    });
    banned.some(function (no) {
      if (!no.about.length) return false;
      return asked.some(function (yes) {
        var shared = no.about.every(function (word) { return yes.about.indexOf(word) !== -1; });
        if (!shared || yes.about.length > no.about.length + 1) return false;
        found.push('One line says "' + snippet(no.text) + '" and another says "' + snippet(yes.text) + '". Keep one.');
        return true;
      });
    });

    return found;
  }

  // What an instruction is about, without its verb: "use any tables" and "a table" both give "table".
  function aboutOf(text) {
    return unique(describe(text).content.filter(function (word) { return !/^(use|using|include|including|add|adding|mention|mentioning|give|show|ask|asking|cite|provide|insert|put)$/.test(word); }).map(stem));
  }

  function first(sentences, pattern) {
    for (var i = 0; i < sentences.length; i++) {
      if (pattern.test(sentences[i].text)) return sentences[i];
    }
    return null;
  }

  function findFiller(sentences) {
    var config = SCORING_CONFIG.penalties.filler;
    var text = sentences.map(function (sentence) { return sentence.text; }).join('\n').toLowerCase().replace(/[\u2018\u2019]/g, "'");
    var phrases = SCORING_CONFIG.fillerPhrases.filter(function (phrase) { return containsTerm(text, phrase); });
    var vague = SCORING_CONFIG.vagueTerms.filter(function (term) { return containsTerm(text, term); });
    var wordLists = sentences.filter(function (sentence) { return sentence.isWordList; });
    var points = phrases.length * config.perPhrase +
      wordLists.length * config.perWordList +
      Math.max(0, vague.length - config.vagueAllowed) * config.perVagueTerm;
    return { points: Math.min(config.max, points), phrases: phrases, vague: vague, wordLists: wordLists };
  }

  // Matches whole words, so "etc" is not found in "fetch" and "best" is not found in "bestow".
  function containsTerm(text, term) {
    var escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp('(^|[^a-z0-9])' + escaped + '(?![a-z0-9])', 'i').test(text);
  }

  // ---------------------------------------------------------------------------
  // Score
  // ---------------------------------------------------------------------------

  function analyzePrompt(rawText) {
    var text = String(rawText || '').trim();
    var wordCount = text ? text.split(/\s+/).length : 0;
    var parsed = readPrompt(text);
    var sentences = parsed.sentences.filter(function (sentence) { return sentence.section !== 'settings'; });
    var instructionWords = sentences.reduce(function (sum, sentence) { return sum + sentence.words; }, 0);

    var goal = readGoal(sentences);
    var context = readContext(sentences, parsed);
    var contextParts = [context.background, context.inputs, context.audience].filter(Boolean).length;
    var requirements = readRequirements(sentences, goal.sentence);
    var done = readDone(sentences, requirements, contextParts > 0);
    var output = readOutput(sentences, requirements, context.inputs);
    var repetition = findRepetition(sentences);
    var contradictions = findContradictions(sentences);
    var filler = findFiller(sentences);

    var signals = {
      goal: goal.task,
      goalDetail: goal.detail,
      background: context.background,
      inputs: context.inputs,
      audience: context.audience,
      done: done.definition,
      doneCheckable: done.checkable,
      outputFormat: output.format,
      outputLimits: output.limits
    };

    var w = SCORING_CONFIG.weights;
    var breakdown = [
      { key: 'goal', label: 'Clear goal', max: w.goal.max, points: (signals.goal ? w.goal.task : 0) + (signals.goalDetail ? w.goal.detail : 0) },
      { key: 'context', label: 'Useful context', max: w.context.max, points: (contextParts >= 1 ? w.context.first : 0) + (contextParts >= 2 ? w.context.second : 0) },
      { key: 'done', label: 'Definition of done', max: w.done.max, points: (signals.done ? w.done.definition : 0) + (signals.doneCheckable ? w.done.checkable : 0) },
      { key: 'output', label: 'Output format and limits', max: w.output.max, points: (signals.outputFormat ? w.output.format : 0) + (signals.outputLimits ? w.output.limits : 0) }
    ];

    var p = SCORING_CONFIG.penalties;
    var penalties = [
      { key: 'contradictions', label: 'Contradictions', max: p.contradictions.max, points: Math.min(p.contradictions.max, contradictions.length * p.contradictions.each) },
      { key: 'repetition', label: 'Repetition', max: p.repetition.max, points: repetition.points },
      { key: 'filler', label: 'Filler and vague words', max: p.filler.max, points: filler.points },
      { key: 'length', label: 'Overlong instructions', max: p.length.max, points: instructionWords > SCORING_CONFIG.maxInstructionWords ? p.length.max : 0 }
    ].filter(function (item) { return item.points > 0; });

    var earned = sumPoints(breakdown);
    var lost = sumPoints(penalties);
    // A prompt with any text scores at least 1, because 0 means "no prompt yet".
    var score = text ? Math.max(1, Math.min(100, earned - lost)) : 0;

    var gates = {
      goal: signals.goal,
      context: contextParts > 0,
      done: signals.done,
      lean: Boolean(text) && contradictions.length === 0 &&
        repetition.points < SCORING_CONFIG.leanGate.repetition &&
        filler.points < SCORING_CONFIG.leanGate.filler
    };

    var suggestions = text ? buildSuggestions(signals, contextParts, repetition, contradictions, filler, instructionWords) : [];

    return {
      score: score,
      copyReady: score >= SCORING_CONFIG.copyGateThreshold &&
        SCORING_CONFIG.blockingGates.every(function (key) { return gates[key]; }),
      wordCount: wordCount,
      instructionWords: instructionWords,
      label: labelForScore(score),
      summary: summaryForScore(score, gates),
      breakdown: breakdown,
      penalties: penalties,
      suggestions: suggestions.slice(0, SCORING_CONFIG.maxSuggestions),
      gates: gates,
      signals: signals,
      features: readFeatures(text, parsed)
    };
  }

  function sumPoints(items) {
    return items.reduce(function (sum, item) { return sum + item.points; }, 0);
  }

  function buildSuggestions(signals, contextParts, repetition, contradictions, filler, instructionWords) {
    var list = contradictions.slice();
    if (repetition.stuffedWord) list.push('"' + repetition.stuffedWord + '" appears ' + repetition.stuffedCount + ' times. Repeating a word does not make a model weigh it more.');
    if (repetition.duplicates.length) list.push('Say this once: "' + snippet(repetition.duplicates[0]) + '"' + (repetition.duplicates.length > 1 ? ' (and ' + (repetition.duplicates.length - 1) + ' more repeated)' : '') + '.');
    if (!signals.goal) list.push('Say what you want done in one sentence that starts with a verb and names the thing to work on.');
    else if (!signals.goalDetail) list.push('Make the goal more specific: name what matters most, or why you need it.');
    if (!signals.done) list.push('Say what the answer must include or achieve, so you both know when it is done. For example: "End with a date for the repair."');
    else if (!signals.doneCheckable) list.push('Make "done" something you could check, such as a count, a test that passes or a question the reader can answer.');
    if (contextParts < 2 && !signals.background) list.push('Add the background a new colleague would need: the situation, what has gone wrong before, or what the result is for.');
    else if (contextParts < 2) list.push('Name who will read the answer, or paste the material to work from.');
    if (!signals.outputFormat) list.push('Say what the answer should look like, such as a table, an email, or the fields to give for each item.');
    if (!signals.outputLimits) list.push('Set a limit on the answer: a length, the exact fields, or what to say when there is nothing to report.');
    if (filler.wordLists.length) list.push('This line is a list of prompt terms, not an instruction: "' + snippet(filler.wordLists[0].text) + '".');
    if (filler.phrases.length) list.push('Cut stock phrases like "' + filler.phrases[0] + '". They do not tell the model anything.');
    if (filler.vague.length > SCORING_CONFIG.penalties.filler.vagueAllowed) list.push('Replace vague words like ' + filler.vague.slice(0, 4).join(', ') + ' with something you could measure.');
    if (instructionWords > SCORING_CONFIG.maxInstructionWords) list.push('The instructions are long (' + instructionWords + ' words, not counting pasted material). Cut what the model would do anyway.');
    return list;
  }

  // Facts that never change the score. models.js turns them into advice for the chosen model.
  function readFeatures(text, parsed) {
    var plain = parsed.sentences.map(function (sentence) { return sentence.text; }).join('\n');
    var has = function (pattern) { return pattern.test(plain); };
    var inSection = function (name) {
      return parsed.sentences.some(function (sentence) { return sentence.section === name; });
    };
    return {
      role: inSection('role') || has(/^(you are|act as) (a|an|the)\b/im),
      examples: parsed.examples.length > 0,
      selfCheck: has(/\b(before (finalizing|you finish|finishing|answering|responding|submitting)[^.\n]*\b(verify|check|review|confirm)|double-check|check your (work|answer)|verify (your|the) (answer|work|output|response))/i),
      writtenReasoning: /<thinking>/i.test(text) || has(/\b(think step[- ]by[- ]step|step[- ]by[- ]step reasoning|(show|explain|write out|include) (all )?(your|the) (reasoning|thinking|chain of thought|thought process))\b/i),
      forceful: (plain.match(/\b(CRITICAL|MUST|ALWAYS|NEVER|IMPORTANT|MANDATORY)\b/g) || []).length >= 2,
      settingsInText: inSection('settings') || has(/\b(set|use) (the |a )?(temperature|top_p|top_k)\b/i),
      negativeOnly: (plain.match(/\b(do not|don't|never|avoid)\b/gi) || []).length >= 3 && !has(/\b(instead|prefer|rather)\b/i),
      labelsItems: has(/\b(classify|categori[sz]e|label|tag|in the style of|match (our|the|my) (style|voice|tone|format))\b/i),
      lengthLimit: has(COUNTED) || inSection('length'),
      mixedDelimiters: parsed.headings >= 2 && parsed.tags >= 2,
      materialWords: words(parsed.material.join('\n')).length,
      materialAfterInstructions: parsed.firstMaterialAt > 0
    };
  }

  function labelForScore(score) {
    var t = SCORING_CONFIG.thresholds;
    if (score >= t.excellent) return 'Excellent prompt';
    if (score >= t.strong) return 'Strong prompt';
    if (score >= t.good) return 'Good prompt';
    if (score >= t.needsDetail) return 'Needs detail';
    if (score > 0) return 'Needs work';
    return 'No prompt yet';
  }

  function summaryForScore(score, gates) {
    var t = SCORING_CONFIG.thresholds;
    if (score === 0) return 'Fill the builder or paste a prompt to get a live rating.';
    var missing = Object.keys(gates).filter(function (key) { return !gates[key]; });
    if (missing.length) return score >= t.good ? 'Usable, but at least one of the four checks below needs attention.' : 'Fix the checks marked below before you use this for important work.';
    if (score >= t.excellent) return 'Ready to try. The goal, the context and the finish line are clear, and nothing gets in the way.';
    if (score >= t.good) return 'Usable. The fixes below would make the result more predictable.';
    return 'The basics are there. Add the missing detail below.';
  }

  return { SCORING_CONFIG: SCORING_CONFIG, analyzePrompt: analyzePrompt, labelForScore: labelForScore, summaryForScore: summaryForScore };
}));
