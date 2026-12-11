// The screens --screenshot captures, in order. The renderer (renderer/app.js, SCREENSHOT_ACTIONS) knows each action.
import { DEMO_HOST } from './demo.mjs';

export const SCREENSHOT_STEPS = [
  { name: '01-setup-check', action: 'setup' },
  { name: '02-settings', action: 'settings' },
  { name: '03-new-story', action: 'new-story' },
  { name: '04-stories', action: 'stories' },
  { name: '05-run-overview', action: 'run-overview' },
  { name: '06-crawl-brief', action: 'crawl-brief' },
  { name: '07-crawl-brief-refused', action: 'crawl-brief-refused', text: `Tried on ${DEMO_HOST} last week.` },
  { name: '08-sign-off', action: 'sign-off' },
  { name: '09-sign-off-empty', action: 'sign-off-empty' },
  { name: '10-board-running', action: 'board-running' },
  { name: '11-board-refusal', action: 'board-refusal' },
  { name: '12-board-finished', action: 'board-finished' },
  { name: '13-setup-fixed', action: 'setup-fixed' },
  { name: '14-settings-dark', action: 'settings-dark' },
  { name: '15-stories-dark', action: 'stories-dark' },
  { name: '16-run-overview-dark', action: 'run-overview-dark' },
  { name: '17-sign-off-dark', action: 'sign-off-dark' },
  { name: '18-board-dark', action: 'board-dark' },
  { name: '19-board-verifier', action: 'board-verifier' },
  { name: '20-verifier-sign-in', action: 'verifier-sign-in' },
  { name: '21-sign-ins', action: 'sign-ins' },
  { name: '22-pull-request', action: 'pull-request' },
  { name: '23-proof-check', action: 'proof-check' },
  { name: '24-fix-rounds', action: 'fix-rounds' },
];
