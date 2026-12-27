import { availableParallelism } from "node:os";
import { isDeepStrictEqual } from "node:util";
import type { Stage } from "./browser.js";
import { findHeavyImports, runChecks } from "./checks.js";
import { isSame, withStatus } from "./compare.js";
import { diagnose } from "./diagnose.js";
import { ASKED_CLOSER, CLOSE_CALL, DIAGNOSED_INTERACTIONS, limitOf, MORE_NODES, relevantMs } from "./limits.js";
import { fastestOf, summarize } from "./samples.js";
import { findSlowSelector } from "./selectors.js";
import type { Finding, Metric, Report, Sample } from "./types.js";
import type { Measured, Versions } from "./versions.js";

/** Two pages only look for causes at once when they do not take each other's processor. */
const HAS_ROOM = availableParallelism() >= 4;
/** Causes that are the same in every run, unlike what the profiler happens to see. */
const isCounted = ({ id }: Finding) => id === "wasted-renders" || id === "remount" || id === "cascade";
const isFixed = ({ status }: Finding) => status === "fixed";

/** Adds to the report why its metrics take as long as they do, and what no metric shows. `nodesBefore`: of the old version. */
export async function explain(versions: Versions, measured: Measured[], nodesBefore: number): Promise<void> {
  const { before, report } = versions;
  const { metrics, findings } = report;
  const isAsked = askedFor(versions, metrics);
  const heavy = HAS_ROOM ? findHeavyImports(versions.current, 1) : undefined;
  heavy?.catch(() => {});
  for (const [index, metric] of metrics.entries()) {
    const one = measured[index];
    if (one && isAsked(metric)) findings.push(...(await findCauses(versions, one, metric, nodesBefore)));
  }
  const checks = await runChecks(versions.current, 1, { heavy });
  report.scaling = checks.scaling;
  if (!before) findings.push(...checks.findings);
  if (checks.failure) throw checks.failure;
  if (!before) return;
  // Loading the same packages takes one version as long as the other.
  const isLoadedAlike = isDeepStrictEqual(versions.current.bundle.packages, before.bundle.packages);
  const heavyOnes = isLoadedAlike ? checks.findings.filter(({ id }) => id === "heavy-import") : undefined;
  const ask = async (stage: Stage, only?: Finding[]) => {
    const options = { heavy: heavyOnes && Promise.resolve(heavyOnes), only: only && new Set(only.map(({ id }) => id)) };
    return (await runChecks(stage, ASKED_CLOSER, options)).findings;
  };
  const compared = await compare(versions, checks.findings, await ask(before), (gone) => ask(versions.current, gone));
  // The first look at the old version may have missed it, or timed it too low.
  const isNew = ({ status, ms }: Finding) => status === "new" && ms > 0;
  const fresh = compared.filter(isNew);
  const old = fresh.length ? await ask(before, fresh) : [];
  findings.push(...compared.flatMap((one) => (isNew(one) ? withStatus([one], old, versions.origin).slice(0, 1) : one)));
  report.findings = acrossMetrics(findings, versions);
}

/** What one metric lost and another still has is not fixed, and what is new in one of them is new. */
function acrossMetrics(findings: Finding[], { origin }: Versions): Finding[] {
  const has = (status: Finding["status"], cause: Finding) =>
    findings.some((one) => one.status === status && isSame(one, cause, origin));
  return findings
    .filter((one) => !isFixed(one) || !(has("new", one) || has("remaining", one)))
    .map((one) => (one.status === "remaining" && one.ms && has("new", one) ? { ...one, status: "new" } : one));
}

function askedFor({ isCompared }: Versions, metrics: Report["metrics"]) {
  const worst = ({ total, before = 0 }: Metric) => Math.max(total, before);
  const interactions = metrics.filter(({ kind }) => kind === "interaction").sort((a, b) => worst(b) - worst(a));
  const slowest = interactions.slice(0, DIAGNOSED_INTERACTIONS);
  const rendersFaster = metrics.some(({ kind, change }) => kind !== "interaction" && change === "faster");
  return (metric: Metric): boolean => {
    const { kind, total, budget, fails, change } = metric;
    // Explaining the old version takes time. A faster render already shows what interactions gained.
    const isFaster = change === "faster" && !(kind === "interaction" && rendersFaster);
    const isSlow = isCompared ? isFaster || total > budget : total > relevantMs(budget);
    return fails || (isSlow && (kind !== "interaction" || slowest.includes(metric)));
  };
}

type AskCloser = (gone: Finding[]) => Promise<Finding[]>;

/** The old side was also asked what is only close to a limit, so "fixed" needs the new one asked alike. */
async function compare({ origin }: Versions, found: Finding[], known: Finding[], askCloser: AskCloser) {
  const compared = withStatus(found, known, origin);
  const gone = compared.filter(isFixed);
  if (!gone.length) return compared;
  const asked = known.filter(({ id }) => gone.some((one) => one.id === id));
  const near = withStatus(await askCloser(gone), asked, origin);
  return [...compared.filter((one) => !isFixed(one)), ...near.filter(isFixed)];
}

async function findCauses(versions: Versions, measured: Measured, metric: Metric, nodesBefore: number) {
  const { total, budget, fails, change } = metric;
  const { after, before } = measured;
  // What was tried last may have left something behind here, too.
  if ((await measured.prepare(versions.current)) === false) await versions.replace(versions.current);
  // Next to an old version its number decides, not the budget.
  const isClose = !versions.isCompared && !fails && total > budget / CLOSE_CALL;
  const subject = { ...measured, fails, isClose, relevantMs: fails ? 1 : relevantMs(budget) };
  const askCloser = async (stage: Stage, samples: Sample[]) =>
    (await diagnose(stage, { ...subject, cost: summarize(samples), fastest: fastestOf(samples) }, ASKED_CLOSER)).causes;
  const old = versions.before;
  const isSteady = change === "same";
  const isMoved = old && before.length > 0 && !isSteady;
  const early = isMoved && HAS_ROOM ? askCloser(old, before) : undefined;
  const nothing: Awaited<ReturnType<typeof diagnose>> = { causes: [] };
  // A metric this fast has no cause that would be listed.
  const diagnosed =
    total > subject.relevantMs
      ? diagnose(versions.current, { ...subject, cost: summarize(after), fastest: fastestOf(after) })
      : nothing;
  const [found, ahead] = await Promise.all([diagnosed, early]);
  if (found.rest) versions.report.notes.push(found.rest);
  // Not next to the other page, whose rules Chrome would count as well.
  const selectorOf = (stage: Stage, samples: Sample[]) =>
    findSlowSelector(stage, measured, summarize(samples)).catch((error: Error) => {
      versions.report.notes.push(
        `Looked for no slow CSS selector, since that stopped: ${error.message.split("\n")[0]}`,
      );
      return [];
    });
  const selectors = fails ? await selectorOf(versions.current, after) : [];
  // That much the nodes would not cost without it.
  for (const cause of found.causes) if (cause.id === "large-dom") cause.ms -= selectors[0]?.ms ?? 0;
  found.causes.push(...selectors);
  if (!old) return found.causes;
  // Explaining the old version takes time, and behind a number that did not move only counted renders can be new.
  const isCompared = isMoved || (before.length > 0 && found.causes.some(isCounted));
  const known = ahead ?? (isCompared ? await askCloser(old, before) : []);
  if (selectors.length && isCompared) known.push(...(await selectorOf(old, before)));
  const causes = isSteady
    ? withStatus(found.causes, known, versions.origin)
    : await compare(versions, found.causes, known, () => askCloser(versions.current, after));
  // What was only close to its limit was no cause to fix.
  const oldLimit = isCompared ? limitOf({ ...subject, cost: summarize(before), fastest: fastestOf(before) }) : 0;
  const hasGrown = versions.report.domNodes > nodesBefore * MORE_NODES;
  // Only a number that moved tells a change from what the profiler happened to see this time.
  return causes.flatMap((cause): Finding[] => {
    if (isFixed(cause)) return cause.ms >= oldLimit && change === "faster" ? [cause] : [];
    const wasThere = (isSteady && !(isCompared && isCounted(cause))) || (cause.id === "large-dom" && !hasGrown);
    return [wasThere ? { ...cause, status: "remaining" } : cause];
  });
}
