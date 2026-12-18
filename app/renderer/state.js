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
  shownRoute: null, // the screen last drawn, for where focus goes next (nav.js)
  storiesFilter: null, // the Stories list's search, filter and hidden toggle while the app is open
};
