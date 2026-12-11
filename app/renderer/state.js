// ---- what the screens share ---------------------------------------------------------------------------------------
export const state = {
  info: null,
  settings: null,
  route: { name: 'setup' },
  runCount: null,
  running: new Map(), // `${slug}/${role}` -> status, for the side bar
  board: null, // { slug, lanes: { role: { session, refusal, raw, el } } } while the board is open
  setupResults: {}, // fix id -> { ok, detail }
  briefMessage: null,
  renderId: 0,
  terms: new Map(), // slug -> the story's shell (terminal.js)
};
