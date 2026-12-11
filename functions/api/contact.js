// Cloudflare Pages Function: POST /api/contact
// Delivery targets (configure at least one in Pages > Settings > Bindings / Variables):
//   LEADS             KV namespace binding   -> every lead is stored as lead:<time>:<id>
//   LEAD_WEBHOOK_URL  environment secret     -> https URL; every lead is also POSTed there
//                                               (Slack/Discord webhooks get a readable alert, others raw JSON)
//   LEAD_SHEET_URL    environment secret     -> https URL of a Google Apps Script web app that adds the
//   LEAD_SHEET_TOKEN  environment secret        lead to a Google Sheet and emails it; receives { token, lead }
// With none configured the endpoint answers 503 and the page falls back to email.
//
// Two forms post here: the homepage contact form (name, email, message) and the
// free shop check on /shops (form: "shop-check"), which also sends phone, company,
// business type, city, interest and a call/text consent flag.

const LIMITS = { name: 120, email: 254, message: 4000, company: 120, phone: 40, city: 80 };
export const BUSINESS_TYPES = ['diesel-shop', 'truck-repair', 'mobile-mechanic', 'fleet', 'towing', 'other'];
export const INTERESTS = ['shop-growth', 'shop-site', 'missed-call', 'monthly-ads', 'custom', 'not-sure'];
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
  });
}

// Shape the alert for the webhook target. Slack and Discord get a readable message
// (with mentions neutralised so lead text can never ping a channel); anything else
// receives the raw lead JSON.
export function webhookPayload(url, lead) {
  let host = '';
  try { host = new URL(url).hostname; } catch { /* handled by caller */ }
  const extra = [
    lead.company && `Business: ${lead.company}`,
    lead.phone && `Phone: ${lead.phone}${lead.consent ? ' (OK to call or text)' : ''}`,
    lead.business_type && `Type: ${lead.business_type}`,
    lead.city && `City: ${lead.city}`,
    lead.interest && `Interested in: ${lead.interest}`,
  ].filter(Boolean).join('\n');
  const title = lead.form === 'shop-check' ? 'New free shop check request' : 'New lead';
  const text = `${title} from helmtechlab.com\nName: ${lead.name}\nEmail: ${lead.email}${extra ? '\n' + extra : ''}\n\n${lead.message}`.slice(0, 1800);
  if (host === 'hooks.slack.com') {
    return { text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') };
  }
  if (host === 'discord.com' || host.endsWith('.discord.com') || host === 'discordapp.com') {
    return { content: text, allowed_mentions: { parse: [] } };
  }
  return lead;
}

function clean(value, max) {
  if (typeof value !== 'string') return '';
  // strip control characters except newline and tab, then trim
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

export async function onRequestPost({ request, env }) {
  if (!(request.headers.get('content-type') || '').includes('application/json')) {
    return json({ ok: false, error: 'bad_request' }, 415);
  }

  const origin = request.headers.get('origin');
  if (origin) {
    let sameOrigin = false;
    try { sameOrigin = new URL(origin).host === new URL(request.url).host; } catch { /* malformed origin */ }
    if (!sameOrigin) return json({ ok: false, error: 'forbidden' }, 403);
  }

  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'bad_request' }, 400); }
  if (!body || typeof body !== 'object') return json({ ok: false, error: 'bad_request' }, 400);

  // Honeypot: real visitors never fill this field. Answer "ok" so bots learn nothing.
  if (typeof body.website === 'string' && body.website.trim() !== '') return json({ ok: true });

  const form = body.form === 'shop-check' ? 'shop-check' : 'contact';
  const name = clean(body.name, LIMITS.name);
  const email = clean(body.email, LIMITS.email);
  const message = clean(body.message, LIMITS.message);
  const company = clean(body.company, LIMITS.company);
  const phone = clean(body.phone, LIMITS.phone);
  const city = clean(body.city, LIMITS.city);
  const business_type = BUSINESS_TYPES.includes(body.business_type) ? body.business_type : '';
  const interest = INTERESTS.includes(body.interest) ? body.interest : '';
  const consent = body.consent === true;

  const fields = {};
  if (!name) fields.name = 'Enter your name.';
  if (!EMAIL_RE.test(email)) fields.email = 'Enter a valid email address.';
  if (form === 'contact' && message.length < 10) fields.message = 'Tell us a little more (at least 10 characters).';
  if (form === 'shop-check') {
    if (phone.replace(/\D/g, '').length < 10) fields.phone = 'Enter a phone number with area code.';
    if (!business_type) fields.business_type = 'Pick the kind of business.';
  }
  if (Object.keys(fields).length) return json({ ok: false, error: 'invalid', fields }, 422);

  const hasKv = env && env.LEADS && typeof env.LEADS.put === 'function';
  const hasHook = env && typeof env.LEAD_WEBHOOK_URL === 'string' && env.LEAD_WEBHOOK_URL.startsWith('https://');
  const hasSheet = env && typeof env.LEAD_SHEET_URL === 'string' && env.LEAD_SHEET_URL.startsWith('https://');
  if (!hasKv && !hasHook && !hasSheet) return json({ ok: false, error: 'not_configured' }, 503);

  const at = new Date().toISOString();
  const id = crypto.randomUUID();
  const lead = { id, at, form, name, email, message, source: 'helmtechlab.com' };
  if (form === 'shop-check') Object.assign(lead, { company, phone, city, business_type, interest, consent });

  let delivered = false;
  if (hasKv) {
    try { await env.LEADS.put(`lead:${at}:${id}`, JSON.stringify(lead)); delivered = true; } catch { /* try the webhook */ }
  }
  if (hasHook) {
    try {
      const res = await fetch(env.LEAD_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(webhookPayload(env.LEAD_WEBHOOK_URL, lead)),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) delivered = true;
    } catch { /* reported below if nothing delivered */ }
  }

  if (hasSheet) {
    try {
      const res = await fetch(env.LEAD_SHEET_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: env.LEAD_SHEET_TOKEN || '', lead }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) delivered = true;
    } catch { /* reported below if nothing delivered */ }
  }

  if (!delivered) return json({ ok: false, error: 'delivery_failed' }, 502);
  return json({ ok: true });
}

export async function onRequest() {
  return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
}
