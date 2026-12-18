// The instance check: facts about the default kiwistack instance, read on the host with the plugin's own read-only
// client, for the crawl brief (the release) and the instance-check role (the installed products).
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HarnessError } from './base.mjs';

/**
 * Reads "glide-australia-02-11-2026__patch5cw49-11-25-2026" as { family: 'Australia', date: '02-11-2026', patch: 5 }.
 * Returns null fields for a tag in another shape.
 */
export function parseBuildTag(tag) {
  const m = /^glide-([a-z]+)-(\d{2}-\d{2}-\d{4})(?:__patch(\d+))?/i.exec(String(tag || ''));
  if (!m) return { family: null, date: null, patch: null };
  return { family: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), date: m[2], patch: m[3] ? Number(m[3]) : null };
}

/** The release as one line for the crawl brief, e.g. "Australia (patch 5)". */
export function releaseLine(release) {
  if (!release?.family) return null;
  return `${release.family}${release.patch != null ? ` (patch ${release.patch})` : ''}`;
}

/**
 * Reads the facts: the build tag and time zone, and every active application published by ServiceNow (custom x_
 * apps are left out: their names can identify clients). A table it can't read is listed under notReadable rather
 * than failing the check. ctx.instanceFacts replaces this in tests.
 */
export async function collectInstanceFacts(ctx, settings) {
  if (ctx.instanceFacts) return ctx.instanceFacts();
  const src = join(settings.kiwiRoot, 'plugins', 'kiwistack', 'mcp', 'servicenow', 'src', 'server.mjs');
  const { defaultContextFactory } = await import(pathToFileURL(src).href);
  const { client, guard } = defaultContextFactory({ env: ctx.env })();
  try {
    await guard.assertInstance();
  } catch (e) {
    if (e?.code === 'PRODUCTION' || /production/i.test(e?.message || '')) {
      throw new HarnessError('PRODUCTION', 'The instance reports glide.installation.production=true, so the instance check reads nothing. ' +
        'Set it to false on a development instance, then start the instance check again.');
    }
    throw new HarnessError('INSTANCE_UNREACHABLE', `The instance check couldn't reach the instance: ${e?.message || e}`);
  }
  const notReadable = [];
  const read = async (table, opts) => {
    try { return await client.query(table, opts); } catch (e) { notReadable.push(`${table}: ${e?.message || e}`); return []; }
  };
  const props = await read('sys_properties', { query: 'name=glide.buildtag.last^ORname=glide.war^ORname=glide.sys.default.tz', fields: 'name,value', limit: 10 });
  const prop = (n) => props.find((r) => r.name === n)?.value || null;
  const tag = prop('glide.buildtag.last') || prop('glide.war');
  // sys_store_app is often blocked for REST by an API-level ACL; its parent sys_scope is readable but also lists custom
  // apps (sys_app), so those are dropped by class as well as by the x_ prefix.
  const products = [];
  for (const table of ['sys_store_app', 'sys_scope']) {
    const before = notReadable.length;
    for (let offset = 0; offset < 5000; offset += 1000) {
      const rows = await read(table, { query: 'active=true', orderBy: 'name', fields: 'name,scope,version,sys_class_name', limit: 1000, offset });
      // Names starting with @ are UI component packages (@servicenow/now-data-row), not products.
      products.push(...rows.filter((r) => !/^x_/.test(r.scope || '') && r.sys_class_name !== 'sys_app' && r.scope !== 'global' && !String(r.name || '').startsWith('@'))
        .map((r) => ({ name: r.name, scope: r.scope, version: r.version })));
      if (rows.length < 1000) break;
    }
    if (notReadable.length === before) break;
  }
  const refused = notReadable.findIndex((n) => n.startsWith('sys_store_app:'));
  if (refused >= 0 && products.length) notReadable[refused] += ' Products were read from sys_scope instead.';
  return { release: { tag, ...parseBuildTag(tag) }, timezone: prop('glide.sys.default.tz'), products, notReadable };
}

/**
 * Writes the instance check's results into a crawl brief: the release on its line, and the products the role chose
 * (at most 12, from instance.md's "## Products for this story") on "Installed products:" lines. Returns the new
 * brief and whether it changed.
 */
export function fillBrief(brief, { release, products = [] }) {
  let out = brief;
  const rel = releaseLine(release);
  if (rel) out = out.replace(/^Release family:.*$/m, `Release family: ${rel}`);
  const list = products.slice(0, 12).map((p) => `- ${p}`).join('\n');
  const block = `Installed products:\n${list || '- none chosen'}\n`;
  if (/^Installed products:\n(?:- .*\n)*/m.test(out)) out = out.replace(/^Installed products:\n(?:- .*\n)*/m, block);
  else out = out.replace(/^(Release family:.*\n)/m, `$1${block}`);
  return { text: out, changed: out !== brief };
}

/**
 * The products the role chose, as "name version" for the crawl brief: only lines under "## Products for this story"
 * in instance.md that start with a product name from the facts. The model's own words (its reasons) never reach the
 * brief; anything not in the facts is dropped.
 */
export function chosenProducts(instanceMd, products = []) {
  const sect = (String(instanceMd).split(/^## Products for this story\s*$/m)[1] || '').split(/^## /m)[0];
  const byLength = [...products].sort((a, b) => String(b.name).length - String(a.name).length);
  const out = [];
  for (const raw of sect.split(/\r?\n/)) {
    const line = raw.replace(/^\s*[-*]\s+/, '').trim();
    const p = line && byLength.find((x) => x.name && line.toLowerCase().startsWith(String(x.name).toLowerCase()));
    if (!p) continue;
    const item = `${p.name}${p.version ? ` ${p.version}` : ''}`;
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

/** instance.json, with one product per line so a model can read it without paging through thousands of lines. */
export function factsJson(facts) {
  const { products = [], ...rest } = facts;
  const head = JSON.stringify(rest, null, 2).replace(/\n}$/, '');
  return `${head},\n  "products": [\n${products.map((p) => `    ${JSON.stringify(p)}`).join(',\n')}\n  ]\n}\n`;
}
