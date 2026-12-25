// Vercel serverless function: proxies chat completions to OpenRouter so the
// API key stays server-side (set as OPENROUTER_API_KEY env var in the Vercel
// project). The static frontend calls this instead of OpenRouter directly.
//
// GET  /api/ai -> { hasKey, defaultModel, defaultAudioModel }
//        Tells the UI which model the deployment's env vars provide, so the
//        settings sheet can show "server default" and leave the field empty.
// POST /api/ai -> { messages, model?, audio? } -> OpenRouter chat completion
//        - `model` empty/absent -> OPENROUTER_MODEL env var -> fallback below
//          (for `audio: true` requests OPENROUTER_AUDIO_MODEL is tried first).
//        - `audio: true` means the last user message carries an audio part;
//          `response_format` is then omitted because audio-capable models
//          often reject it (the system prompt already demands raw JSON).
//
// NOTE: this endpoint is public (same as the site itself). The in-memory rate
// limit below is best-effort; for stronger protection use OpenRouter's credit
// limits or a shared-secret check.
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const FALLBACK_MODEL = 'openai/gpt-4o-mini';
const RATE = { max: 30, windowMs: 60 * 60 * 1000 }; // 30 req/h per IP (best effort)
const MAX_BODY_CHARS = 4.2e6; // ~4.5 MB Vercel request-body limit (base64 audio)
const MODEL_RE = /^[A-Za-z0-9._\-/:@]{1,120}$/;
const hits = new Map(); // ip -> [timestamps]

function cleanModel(m) {
    const s = typeof m === 'string' ? m.trim() : '';
    return MODEL_RE.test(s) ? s : '';
}

function rateLimited(ip) {
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter(t => now - t < RATE.windowMs);
    if (arr.length >= RATE.max) { hits.set(ip, arr); return true; }
    arr.push(now);
    hits.set(ip, arr);
    return false;
}

module.exports = async (req, res) => {
    const key = process.env.OPENROUTER_API_KEY;

    // GET: what the deployment provides (used by the AI settings sheet).
    if (req.method === 'GET') {
        res.status(200).json({
            hasKey: !!key,
            defaultModel: cleanModel(process.env.OPENROUTER_MODEL) || FALLBACK_MODEL,
            defaultAudioModel: cleanModel(process.env.OPENROUTER_AUDIO_MODEL)
        });
        return;
    }

    if (req.method !== 'POST') {
        res.status(405).json({ error: 'POST only' });
        return;
    }
    if (!key) {
        res.status(500).json({ error: 'OPENROUTER_API_KEY is not configured on the server' });
        return;
    }
    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
    if (rateLimited(ip)) {
        res.status(429).json({ error: 'Too many requests — try again later' });
        return;
    }
    try {
        const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
        const { messages, audio } = body;
        if (!Array.isArray(messages) || !messages.length) {
            res.status(400).json({ error: 'messages array required' });
            return;
        }
        const isAudio = audio === true;
        const model = cleanModel(body.model)
            || (isAudio && cleanModel(process.env.OPENROUTER_AUDIO_MODEL))
            || cleanModel(process.env.OPENROUTER_MODEL)
            || FALLBACK_MODEL;

        const payload = { model, messages };
        // Audio-capable models frequently reject response_format: json_object —
        // the system prompt already instructs the model to answer with raw JSON.
        if (!isAudio) payload.response_format = { type: 'json_object' };
        const serialized = JSON.stringify(payload);
        if (serialized.length > MAX_BODY_CHARS) {
            res.status(413).json({ error: 'Request too large — record a shorter clip' });
            return;
        }

        const upstream = await fetch(OPENROUTER_URL, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${key}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': 'https://kcal-tracker.vercel.app',
                'X-Title': 'Kcal Tracker'
            },
            body: serialized
        });
        const status = upstream.status;
        const data = await upstream.json().catch(() => ({}));
        res.status(status).json(data); // pass through OpenRouter's response/errors
    } catch (e) {
        res.status(502).json({ error: 'Upstream request failed: ' + (e.message || 'unknown') });
    }
};