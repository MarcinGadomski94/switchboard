import { useEffect } from 'react';
import type { Plan } from '../../../core/plans.ts';
import { plansApi } from '../../plans/api.ts';
import { Icon } from '../components/index.ts';
import { PROJECT_WORDS } from '../glossary.ts';
import { timeAgo } from '../shared/time.ts';
import { remoteBlock, stepWatch } from './project-model.ts';
import { useNow } from './views-look.tsx';

/** D218: a step's activity changes no plan, so the watch reads the project again this often while it is on screen. */
const REFRESH_MS = 60_000;

/** D218 · the step watch at the top of a running project: what is watched now, and what the head dev did. */
export function StepWatch({ plan, put }: { readonly plan: Plan; readonly put: (plan: Plan) => void }) {
  const now = useNow(30_000);
  const watch = stepWatch(plan, now);
  const refresh = watch !== null && watch.rows.length > 0 && remoteBlock(plan) === null;
  useEffect(() => {
    if (!refresh) return;
    let alive = true;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      plansApi.get(plan.id).then((next) => alive && put(next), () => undefined);
    }, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [refresh, plan.id, put]);
  if (watch === null) return null;
  return (
    <section className="v2-card v2-p-activity v2-p-watch" aria-label={PROJECT_WORDS.watch} data-testid="v2-project-watch" data-on={watch.on || undefined} data-tour="v2-project-watch">
      <div className="v2-row v2-p-wrap">
        <Icon name="eye" size="s" />
        <b>{PROJECT_WORDS.watch}</b>
        <span data-testid="v2-project-watch-headline">{watch.headline}</span>
      </div>
      {watch.on ? <p className="v2-muted v2-p-watch-hint">{watch.hint}</p> : null}
      {watch.rows.length > 0 ? (
        <ul className="v2-p-jira-activity">
          {watch.rows.map((row) => (
            <li key={row.itemId} data-testid="v2-project-watch-step" data-tone={row.tone}>
              <b>{row.step}</b>
              <span className={row.tone === 'look' ? 'v2-p-watch-look' : 'v2-muted'}>{row.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <h4 className="v2-p-subhead v2-p-watch-did">{PROJECT_WORDS.watchActions}</h4>
      {watch.actions.length === 0 ? <p className="v2-muted v2-p-watch-hint">{PROJECT_WORDS.watchNoActions}</p> : null}
      <ul className="v2-p-jira-activity">
        {watch.actions.map((line, index) => (
          <li key={`${line.at}-${index}`} data-testid="v2-project-watch-action">
            <span className="v2-muted v2-mono">{timeAgo(line.at, now)}</span>
            <span className="v2-p-watch-text">{line.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
