// Instant photo estimates with the user's own Anthropic API key. The key stays in this browser, the photo goes
// straight from here to Anthropic, and only the resulting numbers are sent to the app's server.

const STORE = 'afo:anthropic-key';
export const keyStore = {
  get() { try { return localStorage.getItem(STORE) || null; } catch { return null; } },
  set(key) { try { if (key) localStorage.setItem(STORE, key); else localStorage.removeItem(STORE); } catch { /* storage unavailable */ } },
};

const PROMPTS = {
  body: (ctx) => `This is a progress photo the user took of themselves for their own fitness tracking (${ctx}). Estimate their body-fat percentage as a range from visible cues. Photo estimates are rough; say so through the width of the range. Reply with JSON only: {"body_fat_low": number, "body_fat_high": number, "notes": "one or two neutral, practical sentences about what is visible, no judgement"}. If the image does not show a person's physique clearly enough, reply {"unclear": true, "notes": "why"}.`,
  meal: () => `This is a photo of a meal. Estimate what it is and its nutrition for the portion shown. Reply with JSON only: {"name": "short name", "kcal": number, "protein_g": number, "items": ["main components"], "confidence": "low" | "medium" | "high"}. If it is not food, reply {"unclear": true, "notes": "why"}.`,
};

const UNREADABLE = "The photo couldn't be read. Nothing was saved.";

const toBase64 = async (blob) => {
  const b = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

export async function estimatePhoto(key, kind, blob, context) {
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({
        model: 'claude-sonnet-5-5',
        max_tokens: 400,
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: blob.type || 'image/jpeg', data: await toBase64(blob) } }, { type: 'text', text: PROMPTS[kind](context) }] }],
      }),
    });
  } catch { throw new Error(UNREADABLE); }
  if (res.status === 401 || res.status === 403) throw new Error("Anthropic didn't accept your API key. Check it in Settings.");
  if (res.status === 429) throw new Error('Your Anthropic account is busy or out of credit. Try again later.');
  if (!res.ok) throw new Error(UNREADABLE);
  try {
    const data = await res.json();
    const reply = (data.content || []).map((c) => c.text || '').join('');
    const out = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
    if (!out || typeof out !== 'object') throw new Error('bad');
    return out;
  } catch { throw new Error(UNREADABLE); }
}
