import { describe, expect, it } from 'vitest';
import { Lane, isSlowRead } from '../../src/web/api/lane.ts';

describe('D206 · slow reads leave connections free', () => {
  it('only the slow background reads wait in the lane', () => {
    for (const path of ['/api/terminals', '/api/sessions/s1/checkpoints', '/api/sessions/r~pc~s1/files', '/api/sessions/s1/turn-changes?x=1', '/api/sessions/s1/diff/count?scope=head']) expect(isSlowRead(path), path).toBe(true);
    for (const path of ['/api/inbox', '/api/sessions/s1', '/api/sessions/s1/events?limit=200', '/api/sessions/s1/diff?scope=head', '/api/sessions/s1/files/text?path=a']) expect(isSlowRead(path), path).toBe(false);
  });

  it('runs at most its number at once, in order, and a failed one frees its place', async () => {
    const lane = new Lane(2);
    const started: number[] = [];
    const end: Array<(ok: boolean) => void> = [];
    const runs = [0, 1, 2, 3].map((n) => lane.run(() => new Promise<number>((resolve, reject) => (started.push(n), (end[n] = (ok) => (ok ? resolve(n) : reject(new Error('no'))))))));
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    end[1]?.(false);
    await expect(runs[1]).rejects.toThrow('no');
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);
    end[0]?.(true);
    end[2]?.(true);
    await runs[2];
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2, 3]);
    end[3]?.(true);
    await expect(Promise.all([runs[0], runs[2], runs[3]])).resolves.toEqual([0, 2, 3]);
  });
});
