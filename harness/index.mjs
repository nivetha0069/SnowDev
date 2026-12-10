// The SnowDev harness: the host-side backbone of the role split. See harness/API.md.
import { HarnessError, defaultContext, loadSettings as load, saveSettings as save } from './src/base.mjs';
import { applyFix as fix, checkSetup as check } from './src/checks.mjs';
import * as runs from './src/runs.mjs';
import { startRole as start } from './src/roles.mjs';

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
    startRole: async (slug, role, opts) => start(ctx, slug, role, opts),
  };
}

const h = createHarness();
export const {
  loadSettings, saveSettings, checkSetup, applyFix, createRun, listRuns, readRun, readRunFile,
  checkCrawlBrief, readAcceptance, saveAcceptance, signOff, startRole,
} = h;
export { HarnessError };
