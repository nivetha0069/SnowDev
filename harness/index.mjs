// The SnowDev harness: the host-side backbone of the role split. See harness/API.md.
import { HarnessError, defaultContext, loadSettings as load, saveSettings as save } from './src/base.mjs';
import { applyFix as fix, checkSetup as check } from './src/checks.mjs';
import * as runs from './src/runs.mjs';
import * as auto from './src/auto.mjs';
import { roleAgents as agentsOf, sandboxesOf as sandboxes, setRoleAgent as setAgent, setRunModel as setModel, startRole as start } from './src/roles.mjs';

/** Builds the API over a context; tests pass fakes for exec, home, now and resolveHost. */
export function createHarness(overrides = {}) {
  const ctx = defaultContext(overrides);
  return {
    ctx,
    loadSettings: async () => load(ctx),
    saveSettings: async (partial) => save(ctx, partial),
    checkSetup: () => check(ctx),
    applyFix: (id) => fix(ctx, id),
    createRun: (opts) => runs.createRun(ctx, opts),
    listRuns: async () => runs.listRuns(ctx),
    readRun: async (slug) => runs.readRun(ctx, slug),
    readRunFile: async (slug, name) => runs.readRunFile(ctx, slug, name),
    checkCrawlBrief: (slug, opts) => runs.checkCrawlBrief(ctx, slug, opts),
    readAcceptance: async (slug) => runs.readAcceptance(ctx, slug),
    saveAcceptance: (slug, text) => runs.saveAcceptance(ctx, slug, text),
    signOff: (slug, opts) => runs.signOff(ctx, slug, opts),
    recordInstall: (slug, opts) => runs.recordInstall(ctx, slug, opts),
    allowRound: (slug, opts) => runs.allowRound(ctx, slug, opts),
    mergeRun: (slug, opts) => runs.mergeRun(ctx, slug, opts),
    recordPr: (slug, opts) => runs.recordPr(ctx, slug, opts),
    postReview: (slug) => runs.postReview(ctx, slug),
    runGate: (slug, opts) => runs.runGate(ctx, slug, opts),
    installTarget: (slug, opts) => auto.installTarget(ctx, slug, opts),
    installTree: (slug, opts) => auto.installTree(ctx, slug, opts),
    prTargetOf: (slug) => auto.prTargetOf(ctx, slug),
    openPr: (slug, opts) => auto.openPr(ctx, slug, opts),
    setAutoAdvance: async (slug, opts) => auto.setAutoAdvance(ctx, slug, opts),
    noteAutoStep: async (slug, entry) => auto.noteAutoStep(ctx, slug, entry),
    startRole: async (slug, role, opts) => start(ctx, slug, role, opts),
    roleAgents: async () => agentsOf(ctx),
    setRoleAgent: async (role, agent) => setAgent(ctx, role, agent),
    setRunModel: async (slug, role, model) => setModel(ctx, slug, role, model),
    sandboxesOf: (slug, opts) => sandboxes(ctx, slug, opts),
  };
}

const h = createHarness();
export const {
  loadSettings, saveSettings, checkSetup, applyFix, createRun, listRuns, readRun, readRunFile,
  checkCrawlBrief, readAcceptance, saveAcceptance, signOff, recordInstall, allowRound, mergeRun, recordPr, postReview, runGate, startRole, roleAgents, setRoleAgent, setRunModel, sandboxesOf,
  installTarget, installTree, prTargetOf, openPr, setAutoAdvance, noteAutoStep,
} = h;
export { HarnessError };
