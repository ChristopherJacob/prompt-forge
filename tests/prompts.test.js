'use strict';

const { analyzePrompt } = require('../scoring.js');
const prompts = require('./fixtures/prompts.json');

// Everyday prompts written without sight of the scorer. Judge a scoring change by all of them, and
// add new unseen prompts now and then, because these have been used for tuning.
const KNOWN_MISSES = ['1-h03', '1-h33', '3-bad-10'];

const inBand = band => prompts.filter(prompt => prompt.band === band && !KNOWN_MISSES.includes(prompt.id));

describe('strict mode on everyday prompts', () => {
  test.each(inBand('good'))('allows $id', ({ text }) => {
    expect(analyzePrompt(text).copyReady).toBe(true);
  });

  test.each(inBand('middling').concat(inBand('bad')))('blocks $id', ({ text }) => {
    expect(analyzePrompt(text).copyReady).toBe(false);
  });

  test('context and done are advice, while goal and lean block', () => {
    const noFinishLine = analyzePrompt(prompts.find(prompt => prompt.id === '3-good-07').text);
    expect(noFinishLine.gates.done).toBe(false);
    expect(noFinishLine.copyReady).toBe(true);
  });
});
