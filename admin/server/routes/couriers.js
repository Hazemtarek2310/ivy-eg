// Couriers: Bosta's webhook (live parcel status) and its settings. See server/integrations/bosta.js.
import { Router } from 'express';
import { h, need, bad, v, audit, HttpError } from '../http.js';
import * as bosta from '../integrations/bosta.js';

/**
 * POST /api/couriers/bosta/webhook. Mounted in app.js before the session and X-IVY-Admin checks: Bosta is not a
 * signed-in browser. It must send the secret from Settings in its Authorization header (set in Bosta → Settings →
 * API Integration → webhook). Replies quickly; a repeated or older event changes nothing.
 */
export async function bostaWebhook(req, res) {
  try {
    if (Number(req.get('content-length') || 0) > 64 * 1024) return res.status(413).json({ error: 'Too large' });
    const s = await bosta.settings();
    if (!s?.webhook_secret) return res.status(404).json({ error: 'Bosta is not set up in the dashboard' });
    if (!bosta.secretOk(req.get('authorization'), s.webhook_secret)) return res.status(401).json({ error: 'Not allowed' });
    let r;
    try { r = await bosta.recordEvent(req.body); } catch (e) {
      if (/missing|Expected/.test(e.message)) return res.status(400).json({ error: e.message });
      throw e;
    }
    return res.json({ ok: true, saved: r.saved });
  } catch (e) {
    console.error('bosta webhook', e);
    return res.status(500).json({ error: 'Something went wrong on the server' });
  }
}

const r = Router();
const webhookUrl = (req) => `${req.protocol}://${req.get('host')}/api/couriers/bosta/webhook`;

// What the Settings card shows. The webhook secret is shown here (owners with integrations:manage only), because it
// has to be pasted into Bosta; the API key is never sent back.
r.get('/integrations/bosta', need('integrations:manage'), h(async (req) => {
  const s = await bosta.settings();
  return { ...(await bosta.overview()), webhook_url: webhookUrl(req), webhook_secret: s?.webhook_secret || null };
}));

r.put('/integrations/bosta', need('integrations:manage'), h(async (req) => {
  const action = v.oneOf(req.body, 'action', ['connect', 'new_secret', 'api_key', 'disconnect'], { required: true });
  const cur = (await bosta.settings()) || {};
  if (action === 'disconnect') {
    await bosta.saveSettings(null);
    await audit(req, 'disconnect', 'integration', 'bosta');
    return { ok: true };
  }
  if (action === 'api_key') {
    if (!cur.webhook_secret) throw bad('Set up the webhook first');
    const key = v.str(req.body, 'api_key', { max: 500 }) || null;
    await bosta.saveSettings({ ...cur, api_key: key });
    await audit(req, key ? 'set_api_key' : 'remove_api_key', 'integration', 'bosta');
    return { ok: true };
  }
  if (action === 'new_secret' && !cur.webhook_secret) throw new HttpError(400, 'Set up the webhook first');
  const next = { ...cur, webhook_secret: bosta.newSecret() };
  await bosta.saveSettings(next);
  await audit(req, action === 'connect' ? 'connect' : 'new_secret', 'integration', 'bosta');
  return { ok: true, webhook_url: webhookUrl(req), webhook_secret: next.webhook_secret };
}));

export default r;
