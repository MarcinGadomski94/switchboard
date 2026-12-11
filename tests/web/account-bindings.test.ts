import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AccountProfile } from '../../src/core/accounts.ts';
import type { UserProfile } from '../../src/core/user-profiles.ts';
import { bindChoiceLabel, bindableAccountsFor, boundAccountsOf, canBindAccounts, boundAccountsText, boundToText, profileBindOptions, readOnlyBindText } from '../../src/web/v2/settings/account-binding-model.ts';

/** D192 · the two Settings places that bind AI accounts to Switchboard profiles. */

/** The component modules, imported at run time (the server tsconfig has no JSX; Vitest transforms it). */
const ACCOUNTS = '../../src/web/views/settings/AccountsSection.tsx';
const PROFILES = '../../src/web/v2/settings/ProfilesSection.tsx';
const USAGE = '../../src/web/v2/settings/UsageSection.tsx';

function account(over: Partial<AccountProfile>): AccountProfile {
  return {
    id: 'p1',
    cli: 'claude',
    name: 'Work',
    dir: '/tmp/x',
    builtin: false,
    enabled: true,
    position: 0,
    shareSettings: true,
    signIn: 'signed-in',
    account: null,
    usage: null,
    exhausted: null,
    signInCommand: 'claude /login',
    sessions: 0,
    ...over,
  };
}

function person(id: string, name: string, over: Partial<UserProfile> = {}): UserProfile {
  return { id, name, color: 'green', hasPassword: false, isDefault: id === 'default', defaultAccounts: {}, ...over };
}

const ANN = person('ann', 'Ann', { hasPassword: true });
const BO = person('bo', 'Bo');
const ADMIN = person('root', 'Root', { admin: true });

describe('the binding model', () => {
  it('lists a profile its own accounts, with their CLI', () => {
    const all = [account({ id: 'a', name: 'Work', boundTo: { id: 'ann', name: 'Ann', synced: true } }), account({ id: 'b', cli: 'codex', name: 'Spare', boundTo: { id: 'ann', name: 'Ann', synced: false } }), account({ id: 'c', name: 'Shared' })];
    const mine = boundAccountsOf(all, 'ann');
    expect(mine.map((a) => a.id)).toEqual(['a', 'b']);
    expect(boundAccountsText(mine)).toBe('Work (Claude Code), Spare (Codex CLI)');
    expect(boundAccountsText(boundAccountsOf(all, 'bo'))).toBeNull();
  });

  it('only an admin may bind and unbind (the ruling)', () => {
    expect(canBindAccounts(ADMIN)).toBe(true);
    expect(canBindAccounts(ANN)).toBe(false);
    expect(canBindAccounts(null)).toBe(false);
  });

  it('says where a binding lives', () => {
    expect(boundToText(account({}))).toBeNull();
    expect(boundToText(account({ boundTo: { id: 'ann', name: 'Ann', synced: true } }))).toBe('Bound to Ann');
    expect(boundToText(account({ boundTo: { id: 'ann', name: 'Ann', synced: false } }))).toBe('Bound to Ann · on this computer only');
  });

  it('offers a profile every account not already its own, saying which another profile has (2026-12-11)', () => {
    const all = [account({ id: 'a', name: 'Work', boundTo: { id: 'ann', name: 'Ann', synced: true } }), account({ id: 'b', cli: 'codex', name: 'Spare', boundTo: { id: 'bo', name: 'Bo', synced: false } }), account({ id: 'c', cli: 'opencode', name: 'Shared' })];
    const offered = bindableAccountsFor(all, 'ann');
    expect(offered.map((a) => a.id)).toEqual(['b', 'c']);
    expect(offered.map(bindChoiceLabel)).toEqual(['Spare · Codex CLI · bound to Bo', 'Shared · OpenCode']);
    expect(bindableAccountsFor(all, 'new').map((a) => a.id)).toEqual(['a', 'b', 'c']);
    expect(bindableAccountsFor([all[0]!], 'ann')).toEqual([]);
  });

  it('the card’s Profile choice: Everyone, every profile, and a bound one the list lacks', () => {
    expect(profileBindOptions([ANN, BO], account({}))).toEqual([
      { value: '', label: 'Everyone' },
      { value: 'ann', label: 'Ann' },
      { value: 'bo', label: 'Bo' },
    ]);
    expect(profileBindOptions([ANN], account({ boundTo: { id: 'gone', name: 'Gone', synced: true } })).map((o) => o.value)).toEqual(['', 'ann', 'gone']);
    expect(profileBindOptions([ANN], account({ boundTo: { id: 'ann', name: 'Ann', synced: true } })).map((o) => o.value)).toEqual(['', 'ann']);
  });

  it('a non-admin reads the binding with who may change it', () => {
    expect(readOnlyBindText(account({}))).toBe('Profile: Everyone · only an admin changes it');
    expect(readOnlyBindText(account({ boundTo: { id: 'bo', name: 'Bo', synced: true } }))).toBe('Bound to Bo · only an admin changes it');
  });
});

describe('Settings › Accounts: the Profile choice', () => {
  it('offers Everyone and every profile, with the current binding picked and labelled', async () => {
    const { BindRow } = (await import(/* @vite-ignore */ ACCOUNTS)) as { BindRow: (props: Record<string, unknown>) => ReturnType<typeof createElement> };
    const html = renderToStaticMarkup(
      createElement(BindRow, {
        profile: account({ id: 'w', cli: 'codex', boundTo: { id: 'ann', name: 'Ann', synced: false } }),
        people: { profiles: [ANN, BO, ADMIN], activeId: 'root' },
        client: {} as never,
        onChanged: () => undefined,
      }),
    );
    expect(html).toContain('data-testid="account-bind"');
    expect(html).toContain('data-bound-to="ann"');
    expect(html).toContain('data-tour="accounts-profile"');
    expect(html).toContain('>Everyone</option>');
    expect(html).toContain('>Bo</option>');
    expect(html).toMatch(/<option value="ann" selected="">Ann<\/option>/);
    expect(html).toContain('Bound to Ann · on this computer only');
  });

  it('an admin sees Everyone picked for an account bound to no one', async () => {
    const { BindRow } = (await import(/* @vite-ignore */ ACCOUNTS)) as { BindRow: (props: Record<string, unknown>) => ReturnType<typeof createElement> };
    const html = renderToStaticMarkup(createElement(BindRow, { profile: account({}), people: { profiles: [ANN, BO, ADMIN], activeId: 'root' }, client: {} as never, onChanged: () => undefined }));
    expect(html).toMatch(/<option value="" selected="">Everyone<\/option>/);
  });

  it('another profile reads the binding only: no choice, a note that an admin changes it', async () => {
    const { BindRow } = (await import(/* @vite-ignore */ ACCOUNTS)) as { BindRow: (props: Record<string, unknown>) => ReturnType<typeof createElement> };
    const html = renderToStaticMarkup(createElement(BindRow, { profile: account({ boundTo: { id: 'bo', name: 'Bo', synced: true } }), people: { profiles: [ANN, BO, ADMIN], activeId: 'bo' }, client: {} as never, onChanged: () => undefined }));
    expect(html).not.toContain('account-bind-select');
    expect(html).toContain('data-admin="false"');
    expect(html).toContain('Bound to Bo · only an admin changes it');
  });
});

describe('Settings › Profiles: a profile row lists its accounts', () => {
  it('names its accounts, or says it has none', async () => {
    const { ProfileAccountsLine } = (await import(/* @vite-ignore */ PROFILES)) as { ProfileAccountsLine: (props: Record<string, unknown>) => ReturnType<typeof createElement> };
    const some = renderToStaticMarkup(createElement(ProfileAccountsLine, { accounts: [account({ name: 'Work', boundTo: { id: 'ann', name: 'Ann', synced: true } })] }));
    expect(some).toContain('data-tour="v2-profile-accounts"');
    expect(some).toContain('accounts: Work (Claude Code)');
    const none = renderToStaticMarkup(createElement(ProfileAccountsLine, { accounts: [] }));
    expect(none).toContain('no accounts of its own');
    expect(none).toContain('data-count="0"');
  });
});

describe('v2 Settings › Usage & accounts: each card’s Profile (2026-12-11)', () => {
  type Card = (props: Record<string, unknown>) => ReturnType<typeof createElement>;
  it('an admin picks Everyone or a profile, the current one selected', async () => {
    const { AccountProfileBind } = (await import(/* @vite-ignore */ USAGE)) as { AccountProfileBind: Card };
    const html = renderToStaticMarkup(createElement(AccountProfileBind, { account: account({ boundTo: { id: 'bo', name: 'Bo', synced: false } }), profiles: [ANN, BO, ADMIN], admin: true, onBind: async () => undefined }));
    expect(html).toContain('data-testid="v2-account-bind-select"');
    expect(html).toContain('data-tour="v2-account-bind"');
    expect(html).toContain('data-bound-to="bo"');
    expect(html).toMatch(/<option value="bo" selected="">Bo<\/option>/);
    expect(html).toContain('>Everyone</option>');
    expect(html).toContain('Bound on this computer only');
  });

  it('another profile reads it only', async () => {
    const { AccountProfileBind } = (await import(/* @vite-ignore */ USAGE)) as { AccountProfileBind: Card };
    const html = renderToStaticMarkup(createElement(AccountProfileBind, { account: account({}), profiles: [ANN, BO], admin: false, onBind: async () => undefined }));
    expect(html).not.toContain('v2-account-bind-select');
    expect(html).toContain('data-admin="false"');
    expect(html).toContain('Profile: Everyone · only an admin changes it');
  });
});
