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
    copyGateThreshold: 70,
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
      'follow the instructions carefully', 'do your best', 'the best possible answer'
    ],
    // Points a prompt can earn. The category maximums add up to 100.
    weights: {
      goal: { max: 30, task: 20, detail: 10 },
      context: { max: 25, background: 15, inputs: 10 },
      done: { max: 25, definition: 17, checkable: 8 },
      output: { max: 20, format: 12, limits: 8 }
    },
    // Points taken off afterwards. Each entry has a cap, so one habit cannot sink a prompt alone.
    penalties: {
      repetition: { max: 30, perDuplicate: 6 },
      contradictions: { max: 40, each: 20 },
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

  var TASK_VERBS = toSet([
    'add adapt advise analyse analyze answer assess audit brainstorm build calculate categorize check choose',
    'classify clean code combine compare compile compose compute condense convert create critique debug decide',
    'define deploy describe design detect determine develop diagnose document draft edit estimate evaluate examine',
    'explain explore extract find fix forecast gather generate group identify implement improve inspect',
    'interpret investigate label list make map merge migrate model modernize optimize organize outline paraphrase',
    'parse plan predict prepare prioritize produce proofread propose rank recommend reconcile redesign refactor',
    'remove rename reorganize replace research restructure review revise rewrite score scan search select show',
    'simplify solve sort suggest summarise summarize synthesize tag teach test trace transcribe transform translate',
    'troubleshoot turn update upgrade validate verify write'
  ]);

  var OUTPUT_VERBS = /\b(return|returns|give|provide|respond|reply|output|write|format|present|produce|deliver|create|list|include|answer|make|draft|state|report|use|show)\b/i;
  var FORMAT_NOUNS = /\b(json|csv|yaml|xml|html|markdown|tables?|bullets?|bullet points?|bulleted|numbered|list|checklist|e-?mail|memo|report|paragraphs?|sections?|columns?|headings?|code block|diff|patch|slides?|outline|template|one-pager|prose)\b/i;
  var AS_FORMAT = /\b(in|as|into) ((a|an|one|two|three|four|five|\d+) )?([a-z-]+ )?(json|csv|yaml|xml|html|markdown|table|bullets?|bullet points?|list|checklist|e-?mail|memo|outline|slides?|paragraphs?|sentences?)\b/i;
  var UNIT = '(words?|sentences?|paragraphs?|pages?|characters?|tokens?|lines?|rows?|items?|bullets?|bullet points?|steps?|minutes?)';
  var COUNTED = new RegExp('\\b(\\d[\\d,]*|one|two|three|four|five|six|seven|eight|nine|ten)[\\s-]*' + UNIT + '\\b', 'i');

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
      return !JARGON[word] && !MEASURES[word] && !/^\d/.test(word) && !isVague(word);
    }));
    var stopShare = tokens.length ? (tokens.length - content.length) / tokens.length : 0;
    return {
      text: text,
      section: section || 'none',
      words: tokens.length,
      content: content,
      specific: specific,
      // A run of prompt vocabulary with no grammar, such as "goal criteria audience tone schema".
      isWordList: content.length >= 4 && jargon / content.length >= 0.6 && stopShare < 0.3 && !TASK_VERBS[tokens[0]] && !OUTPUT_VERBS.test(tokens[0])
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
            // The fence was the material, so what follows it is a new part of the prompt.
            if (section === 'material') section = null;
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
            var named = section === 'examples' ? 'examples' : (sectionFor(tag[1]) || 'material');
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
        } else {
          section = addText(line, section);
        }
        i++;
      }
    }

    walk(text.replace(/\r\n?/g, '\n'), null);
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

  var LEAD_IN = /^(?:(?:please|now|then|first|next|finally|also|and)[, ]+)+/i;
  var REQUEST = /^(?:you will|you should|(?:your|the|my|our) (?:task|goal|job|objective) is(?: for you)? to|(?:i|we) (?:want|need|would like)(?: you)? to|i'd like you to|help (?:me|us)(?: to)?|can you|could you)\s+/i;

  function readGoal(sentences) {
    var best = null;
    sentences.forEach(function (sentence) {
      if (sentence.isWordList || !PROSE_SECTIONS[sentence.section]) return;
      var stripped = sentence.text.replace(LEAD_IN, '');
      var asked = REQUEST.test(stripped);
      var first = words(stripped.replace(REQUEST, ''))[0];
      var isTask = asked || TASK_VERBS[first];
      var isQuestion = /\?["')]*$/.test(sentence.text) && sentence.specific.length >= 2;
      var inGoalSection = sentence.section === 'goal' && sentence.specific.length >= 2;
      if (!isTask && !isQuestion && !inGoalSection) return;
      var subject = sentence.specific.filter(function (word) { return word !== first; }).length;
      if (subject < 1) return;
      if (!best || subject > best.subject) best = { sentence: sentence, subject: subject };
    });
    var detail = Boolean(best) && (best.subject >= 5 ||
      (best.subject >= 3 && /\b(so that|so (we|i|they|the)|because|in order to|that (would|will|could|can|helps?)|to help|for (a|an|our|my|the))\b/i.test(best.sentence.text)));
    return { task: Boolean(best), detail: detail, sentence: best ? best.sentence : null };
  }

  function specificIn(sentences, section) {
    var all = [];
    sentences.forEach(function (sentence) {
      if (sentence.section === section && !sentence.isWordList) all = all.concat(sentence.specific);
    });
    return unique(all).length;
  }

  function readContext(sentences, parsed, goalSentence) {
    var narrated = sentences.some(function (sentence) {
      if (sentence === goalSentence || sentence.isWordList || !PROSE_SECTIONS[sentence.section]) return false;
      if (/^(you are|you're|act as|if|when|for each)\b/i.test(sentence.text)) return false;
      if (REQUEST.test(sentence.text)) return false;
      return sentence.specific.length >= 4 &&
        /\b(we|we're|we've|our|i|i'm|i've|my|us|the (team|company|organi[sz]ation|client|customers?|project|product|app|system|site|service))\b/i.test(sentence.text);
    });
    var attached = sentences.some(function (sentence) {
      return /\b(attached|pasted|(shown|given|provided|listed) (below|above|here)|(text|notes|data|code|document|email|transcript) (below|above))\b/i.test(sentence.text);
    });
    var audience = specificIn(sentences, 'audience') >= 1 || sentences.some(function (sentence) {
      return !sentence.isWordList &&
        /\b(for|to) ((a|an|our|the|my|busy|new|non-technical|technical|senior)\s+)*([a-z-]+\s+){0,2}(audience|readers|executives|leaders|leadership|customers|engineers|developers|students|beginners|users|team|managers|board|clients|patients|parents|analysts)\b|\b(e-?mail|letter|note|message|reply|memo|post|announcement|proposal|invite) (to|for) \w+|\b(aimed at|written for|audience is|readers are) \w+/i.test(sentence.text);
    });
    return {
      background: narrated || specificIn(sentences, 'context') >= 5,
      inputs: parsed.material.length > 0 || attached,
      audience: audience
    };
  }

  var DONE_PHRASE = /\b(done|finished|complete)\s+(when|once|if)\b|\bsuccess (looks like|means|is when)\b|\b(succeeds?|successful) (when|if)\b|\bacceptance criteria\b|\bmust satisfy\b|\ba (good|great|useful|successful|strong) (answer|result|response|draft|review|report|summary|output)\b/i;

  function readDone(sentences) {
    var found = sentences.filter(function (sentence) {
      if (sentence.isWordList) return false;
      if (sentence.section !== 'done' && !DONE_PHRASE.test(sentence.text)) return false;
      return sentence.specific.length >= 2 || COUNTED.test(sentence.text);
    });
    return {
      definition: found.length > 0,
      checkable: found.some(function (sentence) {
        return /\d|\b(every|each|all|none|no|zero|only|at least|at most|without|pass|passes|passing|can|could|before|exactly|match|matches|nothing|states?|names|lists|includes?|covers?)\b/i.test(sentence.text);
      })
    };
  }

  function readOutput(sentences) {
    var usable = sentences.filter(function (sentence) { return !sentence.isWordList && sentence.section !== 'settings'; });
    var format = usable.some(function (sentence) {
      if (sentence.section === 'output') return sentence.content.length > 0;
      return (OUTPUT_VERBS.test(sentence.text) && FORMAT_NOUNS.test(sentence.text)) ||
        AS_FORMAT.test(sentence.text) ||
        /\bfor (each|every)\b.*\b(give|list|include|provide|state|show|return|write|note)\b/i.test(sentence.text) ||
        /\b(give|list|include|provide|state|show|return|write|note)\b.*\bfor (each|every)\b/i.test(sentence.text);
    });
    var limits = usable.some(function (sentence) {
      return (sentence.section === 'length' && sentence.words > 0) ||
        COUNTED.test(sentence.text) ||
        /\b(concise|concisely|brief|briefly|one paragraph|one sentence|one page|a single (word|sentence|paragraph|page)|(don't|do not) pad)\b/i.test(sentence.text) ||
        /\b(columns?|keys?|fields?|sections?)\s*(:|are|named|called)/i.test(sentence.text) ||
        /\bif (you (find|have)|there (are|is|'s)|nothing|no|none)\b.*\b(say|return|write|use|state|leave)\b|\bnull (for|when|if)\b/i.test(sentence.text);
    });
    return { format: format, limits: limits };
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
    var points = duplicates.length * config.perDuplicate +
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

  function findContradictions(sentences) {
    var found = [];
    var highest = {};
    var lowest = {};

    function number(value) { return Number(value.replace(/,/g, '')); }
    function unitKey(unit) { return unit.toLowerCase().replace(/^bullet points?$/, 'bullet').replace(/s$/, ''); }

    sentences.forEach(function (sentence) {
      if (PART_OF_ANSWER.test(sentence.text)) return;
      var upper = new RegExp('\\b((?:under|below|at most|no more than|up to|fewer than|less than|maximum(?: of)?|max)\\s+(\\d[\\d,]*)\\s*' + UNIT + '|(\\d[\\d,]*)\\s*' + UNIT + '\\s+(?:maximum|max|or (?:less|fewer)))\\b', 'i').exec(sentence.text);
      var lower = new RegExp('\\b((?:over|above|at least|no (?:less|fewer) than|more than|minimum(?: of)?|min)\\s+(\\d[\\d,]*)\\s*' + UNIT + '|(\\d[\\d,]*)\\s*' + UNIT + '\\s+(?:minimum|min|or more))\\b', 'i').exec(sentence.text);
      // "no more than 50 words" also reads as "more than 50 words", so the upper bound wins.
      if (upper && lower && upper.index <= lower.index && upper.index + upper[0].length >= lower.index + lower[0].length) lower = null;
      if (upper) keep(highest, upper, function (a, b) { return a < b; });
      if (lower) keep(lowest, lower, function (a, b) { return a > b; });
    });

    function keep(store, match, better) {
      var value = number(match[2] || match[4]);
      var unit = unitKey(match[3] || match[5]);
      if (!store[unit] || better(value, store[unit].value)) store[unit] = { value: value, text: match[0] };
    }

    Object.keys(highest).forEach(function (unit) {
      if (lowest[unit] && lowest[unit].value > highest[unit].value) {
        found.push('Two length limits disagree: "' + highest[unit].text + '" and "' + lowest[unit].text + '". Keep one.');
      }
    });

    var exclusive = {};
    sentences.forEach(function (sentence) {
      if (/\bnot only\b/i.test(sentence.text)) return;
      var match = /\b(json|csv|yaml|xml|html|markdown table|table|prose|bullets?|bullet points?|plain text)\s+only\b/i.exec(sentence.text) ||
        /\b(?:return|respond|reply|answer|output)\b[^.]{0,30}\bonly\b[^.]{0,20}?\b(json|csv|yaml|xml|html|markdown table|table|prose|bullets?|bullet points?|plain text)\b/i.exec(sentence.text);
      if (!match) return;
      var kind = match[1].toLowerCase().replace('markdown ', '').replace(/^bullet.*/, 'bullets');
      exclusive[kind] = match[1];
    });
    var kinds = Object.keys(exclusive);
    if (kinds.length > 1) {
      found.push('The answer cannot be only ' + exclusive[kinds[0]] + ' and only ' + exclusive[kinds[1]] + '. Pick one format.');
    }

    var short = first(sentences, /\b(be (brief|concise)|(keep|make) (it|this|the (answer|response|reply)) (brief|short|concise)|as (short|brief) as possible|length: (brief|short))\b/i);
    var long = first(sentences, /\b(exhaustive|as (much|many) details? as possible|as (detailed|long|thorough) as possible|in great detail|extremely detailed|leave nothing out)\b/i);
    if (short && long && short !== long && !PART_OF_ANSWER.test(short.text) && !PART_OF_ANSWER.test(long.text)) {
      found.push('The prompt asks for a short answer ("' + snippet(short.text) + '") and an exhaustive one ("' + snippet(long.text) + '"). Say which matters more.');
    }

    var toneLines = sentences.filter(function (sentence) {
      return (sentence.section === 'tone' || /\b(tone|style|voice|sound|write)\b/i.test(sentence.text)) &&
        !/\b(not|avoid|nor|instead|rather|between|never|than)\b/i.test(sentence.text);
    });
    if (first(toneLines, /\bformal\b/i) && first(toneLines, /\b(casual|informal|conversational)\b/i)) {
      found.push('The tone is both formal and casual. Choose the one your reader expects.');
    }

    ['bullets', 'bullet points', 'tables', 'headings', 'emojis?', 'citations', 'examples', 'jargon', 'markdown', 'code blocks'].forEach(function (thing) {
      var banned = first(sentences, new RegExp('\\b(?:do not|don\'t|never|avoid) (?:use |using |include |including |add |adding )?(?:any )?' + thing + '\\b', 'i'));
      var wanted = first(sentences, new RegExp('^(?:always |please )?(?:use|include|add) (?:[a-z]+ )?' + thing + '\\b', 'i'));
      if (banned && wanted && !CONDITIONAL.test(banned.text) && !CONDITIONAL.test(wanted.text)) {
        found.push('One line says "' + snippet(banned.text) + '" and another says "' + snippet(wanted.text) + '". Keep one.');
      }
    });

    return found;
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
    var context = readContext(sentences, parsed, goal.sentence);
    var done = readDone(sentences);
    var output = readOutput(sentences);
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
      { key: 'context', label: 'Useful context', max: w.context.max, points: (signals.background ? w.context.background : 0) + (signals.inputs || signals.audience ? w.context.inputs : 0) },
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
      context: signals.background || signals.inputs || signals.audience,
      done: signals.done,
      lean: Boolean(text) && contradictions.length === 0 &&
        repetition.points < SCORING_CONFIG.leanGate.repetition &&
        filler.points < SCORING_CONFIG.leanGate.filler
    };

    var suggestions = text ? buildSuggestions(signals, repetition, contradictions, filler, instructionWords) : [];

    return {
      score: score,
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

  function buildSuggestions(signals, repetition, contradictions, filler, instructionWords) {
    var list = contradictions.slice();
    if (repetition.stuffedWord) list.push('"' + repetition.stuffedWord + '" appears ' + repetition.stuffedCount + ' times. Repeating a word does not make a model weigh it more.');
    if (repetition.duplicates.length) list.push('Say this once: "' + snippet(repetition.duplicates[0]) + '"' + (repetition.duplicates.length > 1 ? ' (and ' + (repetition.duplicates.length - 1) + ' more repeated)' : '') + '.');
    if (!signals.goal) list.push('Say what you want done in one sentence that starts with a verb and names the thing to work on.');
    else if (!signals.goalDetail) list.push('Make the goal more specific: name what matters most, or why you need it.');
    if (!signals.done) list.push('Say when the work is done, for example "You\'re done when every changed function has been checked."');
    else if (!signals.doneCheckable) list.push('Make "done" something you could check, such as a count, a test that passes or a question the reader can answer.');
    if (!signals.background) list.push('Add the background a new colleague would need: the situation, what has gone wrong before, or what the result is for.');
    if (!signals.inputs && !signals.audience) list.push('Name who will read the answer, or paste the material to work from.');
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
    if (missing.length) return score >= t.good ? 'Usable, but at least one of the four checks below still needs attention.' : 'Fix the checks marked below before you use this for important work.';
    if (score >= t.excellent) return 'Ready to try. The goal, the context and the finish line are clear, and nothing gets in the way.';
    if (score >= t.good) return 'Usable. The fixes below would make the result more predictable.';
    return 'The basics are there. Add the missing detail below.';
  }

  return { SCORING_CONFIG: SCORING_CONFIG, analyzePrompt: analyzePrompt, labelForScore: labelForScore, summaryForScore: summaryForScore };
}));
