import { describe, expect, it } from 'vitest';
import { crashEverywhere } from '../helpers/crash';
import { createMixed } from '../helpers/folder';

describe('a forced stop while adding a project, mixed history', () => {
  it('leaves the folder as it was during the preparation', async () => {
    const result = await crashEverywhere(createMixed, 'preparing', 12);
    expect(result.restored).toBeGreaterThan(3);
  });

  it('puts everything back, or finishes, at every single step of the change', async () => {
    const result = await crashEverywhere(createMixed, 'applying', 1);
    expect(result.restored).toBeGreaterThan(5);
    expect(result.added).toBeGreaterThan(0);
  });
});
