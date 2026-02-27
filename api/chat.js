// Vercel Serverless Function — Proxies requests to Anthropic API
// The API key is stored as a Vercel environment variable (ANTHROPIC_API_KEY)
// Users never see or need the key.

const RATE_LIMIT_MAX = 20; // Max messages per session window
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour window

// Simple in-memory rate limiter (resets on cold starts, which is fine for light use)
const rateLimitMap = new Map();

function isRateLimited(clientIP) {
    const now = Date.now();
    const record = rateLimitMap.get(clientIP);

    if (!record || now - record.windowStart > RATE_LIMIT_WINDOW_MS) {
        rateLimitMap.set(clientIP, { windowStart: now, count: 1 });
        return false;
    }

    if (record.count >= RATE_LIMIT_MAX) {
        return true;
    }

    record.count++;
    return false;
}

function getRemainingMessages(clientIP) {
    const record = rateLimitMap.get(clientIP);
    if (!record) return RATE_LIMIT_MAX;
    const now = Date.now();
    if (now - record.windowStart > RATE_LIMIT_WINDOW_MS) return RATE_LIMIT_MAX;
    return Math.max(0, RATE_LIMIT_MAX - record.count);
}

export default async function handler(req, res) {
    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    // Handle preflight
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    // Only allow POST
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    // Check API key is configured
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
        return res.status(500).json({
            error: 'Server configuration error. The API key has not been set up yet.'
        });
    }

    // Rate limiting
    const clientIP = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || 'unknown';
    if (isRateLimited(clientIP)) {
        return res.status(429).json({
            error: 'You have reached the message limit (20 messages per hour). Please take a moment to reflect, and return shortly.',
            remaining: 0
        });
    }

    try {
        const { messages, system } = req.body;

        if (!messages || !Array.isArray(messages)) {
            return res.status(400).json({ error: 'Invalid request: messages array is required.' });
        }

        // Call Anthropic API
        const response = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify({
                model: 'claude-sonnet-4-20250514',
                max_tokens: 1024,
                system: system || '',
                messages: messages
            })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            const status = response.status;

            if (status === 429) {
                return res.status(429).json({
                    error: 'The service is currently busy. Please wait a moment and try again.'
                });
            } else if (status === 529) {
                return res.status(503).json({
                    error: 'The service is temporarily overloaded. Please try again in a moment.'
                });
            } else {
                return res.status(status).json({
                    error: errorData.error?.message || `Service error (${status})`
                });
            }
        }

        const data = await response.json();
        const remaining = getRemainingMessages(clientIP);

        return res.status(200).json({
            content: data.content,
            remaining: remaining
        });

    } catch (error) {
        console.error('Proxy error:', error);
        return res.status(500).json({
            error: 'An unexpected error occurred. Please try again.'
        });
    }
}
