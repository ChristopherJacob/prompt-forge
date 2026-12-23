'use strict';

const { TARGETS, EFFORT_LABELS, tipsFor, normalizeEffort, settingsFor } = require('../models.js');
const { analyzePrompt } = require('../scoring.js');

const tips = (target, prompt) => tipsFor(target, analyzePrompt(prompt)).join('\n');

describe('effort', () => {
  test('every level has a label', () => {
    Object.values(TARGETS).forEach(target => target.effort.forEach(level => expect(EFFORT_LABELS[level]).toBeTruthy()));
  });

  test('keeps a supported level and lowers one the model lacks', () => {
    expect(normalizeEffort('claude', 'xhigh')).toBe('xhigh');
    expect(normalizeEffort('gemini', 'max')).toBe('high');
    expect(normalizeEffort('claude', '')).toBe('');
    expect(normalizeEffort('claude', 'Low temperature for factual tasks')).toBe('');
  });

  test('names the right setting for each provider', () => {
    expect(settingsFor('claude', 'high').effortText).toBe('Set output_config.effort to high.');
    expect(settingsFor('gpt', 'low').effortText).toBe('Set reasoning.effort to low.');
    expect(settingsFor('gemini', '').effortText).toMatch(/thinking_level.*default/);
    expect(settingsFor('unknown', 'low').target).toBe('any');
  });
});

describe('tipsFor', () => {
  test('gives no tips for an empty prompt', () => {
    expect(tips('claude', '')).toBe('');
  });

  test('written-out reasoning gets different advice for each model', () => {
    const prompt = 'Compare the two plans. Think step by step and show your reasoning.';
    expect(tips('claude', prompt)).toMatch(/can refuse/);
    expect(tips('gpt', prompt)).toMatch(/OpenAI says/);
    expect(tips('gemini', prompt)).toMatch(/already thinks/);
  });

  test('spots the temperature note that version 1.0 wrote into prompts', () => {
    const old = '### Objective\nFix the login bug\n\n### Suggested model settings\nMedium temperature for balanced reasoning and writing';
    expect(tips('any', old)).toMatch(/settings out of the prompt/);
    expect(tips('any', 'Report the average temperature in Oslo.')).not.toMatch(/settings out of the prompt/);
  });

  test('asks for examples only when the task or model calls for them', () => {
    expect(tips('any', 'Draft a reply to the landlord.')).not.toMatch(/example/i);
    expect(tips('any', 'Classify each support ticket by product area.')).toMatch(/examples/);
    expect(tips('gemini', 'Draft a reply to the landlord.')).toMatch(/examples/);
  });

  test('the target model never changes the score', () => {
    const analysis = analyzePrompt('Draft a reply to the landlord.');
    const before = analysis.score;
    Object.keys(TARGETS).forEach(target => tipsFor(target, analysis));
    expect(analysis.score).toBe(before);
  });
});
