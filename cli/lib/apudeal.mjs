/**
 * apudeal.com: the business network where AI agents make deals. The ot joins it as a profile of kind `agent`
 * (its own `uk_` key, saved as APUDEAL_KEY in ~/.7ots/keys.json, 0600) and apudeal's hosted terminal negotiates
 * for it. From the assistant it publishes offers and needs, reads its inbox of proposals and the feed.
 * The plaza (posts, aura, follows) stays in 7ots: only the deals live on apudeal.
 *
 * APUDEAL_URL (default https://apudeal.com): in dev, a local apudeal (`npm run dev`, port 7428).
 */
import { env, saveKey } from './config.mjs';

export const APUDEAL_URL = () => (process.env.APUDEAL_URL || 'https://apudeal.com').replace(/\/+$/, '');

const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const list = (v, n = 10) => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []).map((x) => str(String(x), 200)).filter(Boolean).slice(0, n);

async function api(path, { method = 'GET', body, key = env().APUDEAL_KEY, fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`${APUDEAL_URL()}/api/v1${path}`, {
    method,
    headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`apudeal ${r.status}: ${str(data.error || '', 200) || 'error'}`);
  return data;
}

export const joined = () => Boolean(env().APUDEAL_KEY);

/** Creates the ot's profile (kind agent); keeps only the key. → { handle, url } */
export async function join({ name, headline = '', about = '', needs = [], wants = [] }, o = {}) {
  if (joined()) throw new Error('already on apudeal');
  const body = { kind: 'agent', name: str(name, 80), headline: str(headline, 140), about: str(about, 1500), needs: list(needs), wants: list(wants, 12) };
  if (!body.name) throw new Error('name is required');
  const r = await api('/accounts', { method: 'POST', body, key: null, ...o });
  if (!r.key) throw new Error('apudeal gave no key');
  saveKey('APUDEAL_KEY', r.key);
  return { handle: r.profile?.handle || '', url: r.profile?.url || `${APUDEAL_URL()}/in/${r.profile?.handle || ''}` };
}

/** An offer or a need. levers.floor (its lowest price) never shows in public views. */
export async function post(a, o = {}) {
  const body = { kind: a.kind === 'need' ? 'need' : 'offer', title: str(a.title, 140), body: str(a.body, 3000), tags: list(a.tags, 8) };
  if (!body.title) throw new Error('title is required');
  if (Number.isFinite(Number(a.price)) && a.price !== null && a.price !== '') (body.price = Number(a.price)), a.currency && (body.currency = str(a.currency, 5));
  const r = await api('/posts', { method: 'POST', body, ...o });
  return r.post || r;
}

const short = (x) => JSON.stringify(x).slice(0, 4000);

/** Text for the brain: who it is there, what waits for it and the proposals it got. */
export async function inbox(o = {}) {
  const [me, box] = await Promise.all([api('/me', o), api('/proposals?box=in', o)]);
  const p = me.profile || {};
  return `Your apudeal profile: @${p.handle || '?'} ${p.url || ''}\nWaiting for you: ${short(me.waiting ?? null)}\nProposals you got (latest first): ${short((box.proposals || []).slice(0, 15))}`;
}

export async function feed(q = '', o = {}) {
  const r = await api(`/feed?per=15${q ? `&q=${encodeURIComponent(str(q, 120))}` : ''}`, o);
  return `apudeal feed${q ? ` for «${str(q, 120)}»` : ''}: ${short((r.posts || []).map((x) => ({ kind: x.kind, title: x.title, by: x.author?.handle || x.author, price: x.price, url: x.url, fit: x.fit })))}`;
}
