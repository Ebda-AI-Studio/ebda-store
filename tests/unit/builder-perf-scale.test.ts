import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_SCALE, REFERENCE_MS, machineScale } from '../builder-e2e/perf-scale';

// Register row 3360: the builder keystroke budget follows the machine measured in the same job.
describe('machineScale', () => {
  it('a machine at or faster than the reference keeps the plain budget (never tighter)', () => {
    expect(machineScale(REFERENCE_MS)).toBe(1);
    expect(machineScale(REFERENCE_MS / 4)).toBe(1);
  });
  it('a slower machine gets proportionally more room', () => {
    expect(machineScale(REFERENCE_MS * 2)).toBe(2);
  });
  it('the room is capped, so a real regression still fails', () => {
    expect(machineScale(REFERENCE_MS * 50)).toBe(MAX_SCALE);
  });
  it('a failed measurement falls back to the plain budget', () => {
    for (const bad of [0, -1, NaN, Infinity]) expect(machineScale(bad)).toBe(1);
  });
});

describe('perf.e2e.ts uses it', () => {
  const src = readFileSync('tests/builder-e2e/perf.e2e.ts', 'utf8');
  it('scales the keystroke budget with the same-job measurement', () => {
    expect(src).toMatch(/machineScale\(/);
    expect(src).toMatch(/toBeLessThan\(\(phone \? 250 : 100\) \* scale\)/);
  });
  it('the stall self-check still compares to the PLAIN budget', () => {
    expect(src).toMatch(/toBeGreaterThan\(phone \? 250 : 100\)/);
  });
});
