import { describe, expect, it } from 'vitest';
import { ciChip, isNotStartedAnnotation, notStartedReading, parsePrReading } from '../../src/core/ci.ts';

const fail = (name: string) => ({ name, status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: `https://github.com/a/b/actions/runs/1/job/${name.length}` });
const reading = (rollup: unknown[]) => parsePrReading(JSON.stringify({ number: 7, state: 'OPEN', headRefOid: 'abc', statusCheckRollup: rollup }))!;

describe('not-started checks', () => {
  it('parsePrReading lists the running checks', () => {
    const pr = reading([{ name: 'a', status: 'QUEUED' }, { name: 'b', status: 'IN_PROGRESS' }, fail('c')]);
    expect(pr.running).toEqual(['a', 'b']);
  });

  it('notStartedReading: not-started with the failing names, or pending while others run', () => {
    const pr = reading([fail('test'), fail('lint')]);
    expect(notStartedReading(pr).checks).toEqual({ state: 'not-started', summary: 'not started: test, lint', sha: 'abc' });
    expect(notStartedReading(pr).failing).toEqual(pr.failing);
    const busy = reading([fail('test'), { name: 'build', status: 'IN_PROGRESS' }]);
    expect(notStartedReading(busy).checks).toEqual({ state: 'pending', summary: 'running: build', sha: 'abc' });
  });

  it('isNotStartedAnnotation spots the billing message', () => {
    expect(isNotStartedAnnotation(['The job was not started because recent account payments have failed or your spending limit needs to be increased.'])).toBe(true);
    expect(isNotStartedAnnotation(['Process completed with exit code 1.'])).toBe(false);
    expect(isNotStartedAnnotation([])).toBe(false);
  });

  it('isNotStartedAnnotation: a ran-and-failed job that only mentions billing is not not-started', () => {
    expect(isNotStartedAnnotation(["The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings"])).toBe(true);
    expect(isNotStartedAnnotation(["src/Billing/Invoice.cs(12,5): error CS0103: The name 'x' does not exist"])).toBe(false);
    expect(isNotStartedAnnotation(['BillingServiceTests.Charge failed'])).toBe(false);
    // Both halves must be in the same message.
    expect(isNotStartedAnnotation(['Step was not started', 'BillingServiceTests.Charge failed'])).toBe(false);
  });

  it('the chip names it', () => {
    const pr = { worktreeId: 'w', repo: 'r', branch: 'b', number: 7, url: null, state: 'OPEN', checks: 'not-started', summary: null, review: null, ready: false, attempts: 0, maxAttempts: 3, stopped: null, checkedAt: null } as never;
    expect(ciChip([pr])).toMatchObject({ state: 'not-started', label: 'PR #7 · Actions not started' });
  });
});
