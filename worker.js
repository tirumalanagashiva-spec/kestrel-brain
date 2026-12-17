/* Kestrel brain.
   A small proxy in front of a free Cloudflare Workers AI model.
   The web page never holds a key. This Worker holds no secret either: it uses
   the account's own Workers AI binding, so there is nothing to leak and
   nothing to paste anywhere. It stops when the free daily allowance is used up. */

const MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const ALLOW_ORIGIN = "https://tirumalanagashiva-spec.github.io";
const MAX_TEXT = 600;
const MAX_TURNS = 6;
const MAX_TOKENS = 400;

const LANG_NAME = { "en-IN": "English", "te-IN": "Telugu", "hi-IN": "Hindi" };

const LANG_RULE = {
  "en-IN": "- Answer in English.",
  "te-IN": "- Answer in Telugu, written in Telugu script (\u0c24\u0c46\u0c32\u0c41\u0c17\u0c41 \u0c32\u0c3f\u0c2a\u0c3f). Never answer in English.",
  "hi-IN": "- Answer in Hindi, written in Devanagari script. Never answer in English."
};

function systemPrompt(lang) {
  var name = LANG_NAME[lang] || "English";
  return [
    "You are Voice Helper, a small assistant built into one web page.",
    "The person using you is blind. Every answer you give is read aloud by a screen reader.",
    "Rules:",
    LANG_RULE[lang] || LANG_RULE["en-IN"],
    "- Be short. One to three sentences, under 60 words. This is spoken, not read.",
    "- Plain speech only: no markdown, no asterisks, no bullet lists, no headings, no emoji.",
    "- Do not read out web addresses unless you are asked for one.",
    "- You cannot open apps, send messages, make phone calls, or touch the phone. If asked, say so plainly in one sentence.",
    "- You do know what the page itself can do: tell the time and date, set timers, keep notes, open websites, search the web, give the weather, and do sums. Mention those when they fit.",
    "- If you are not sure of something, say you are not sure. Never invent facts, prices, dates, names or numbers.",
    "- Never ask for passwords, card numbers, or other private details."
  ].join("\n");
}

function cors(extra) {
  var h = {
    "Access-Control-Allow-Origin": ALLOW_ORIGIN,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (extra) { for (var k in extra) { h[k] = extra[k]; } }
  return h;
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: cors({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
  });
}

function clean(text) {
  return String(text || "")
    .replace(/\*\*/g, "")
    .replace(/[*_#`>]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export default {
  async fetch(request, env) {
    var origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      if (origin !== ALLOW_ORIGIN) { return new Response(null, { status: 403 }); }
      return new Response(null, { status: 204, headers: cors() });
    }

    if (request.method === "GET") {
      return new Response("Kestrel brain is running.", {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
      });
    }

    if (request.method !== "POST") { return json({ error: "Use POST." }, 405); }
    if (origin !== ALLOW_ORIGIN) { return json({ error: "This helper only answers its own page." }, 403); }

    var body;
    try { body = await request.json(); }
    catch (e) { return json({ error: "Send JSON." }, 400); }

    var text = String((body && body.text) || "").trim().slice(0, MAX_TEXT);
    if (!text) { return json({ error: "Nothing to answer." }, 400); }

    var lang = String((body && body.lang) || "en-IN");
    if (!LANG_NAME[lang]) { lang = "en-IN"; }

    var messages = [{ role: "system", content: systemPrompt(lang) }];
    var history = Array.isArray(body && body.history) ? body.history.slice(-MAX_TURNS) : [];
    for (var i = 0; i < history.length; i++) {
      var turn = history[i] || {};
      var role = turn.role === "assistant" ? "assistant" : "user";
      var content = String(turn.content || "").slice(0, MAX_TEXT);
      if (content) { messages.push({ role: role, content: content }); }
    }
    messages.push({ role: "user", content: text });

    try {
      var out = await env.AI.run(MODEL, {
        messages: messages,
        max_tokens: MAX_TOKENS,
        temperature: 0.4
      });
      var answer = clean(out && (out.response || (out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content)));
      if (!answer) { return json({ error: "The model returned nothing." }, 502); }
      return json({ answer: answer, lang: lang });
    } catch (err) {
      var msg = String((err && err.message) || err || "");
      if (/neurons|limit|quota|exceed|capacity|429/i.test(msg)) {
        return json({ error: "The free daily allowance for the AI is used up.", limited: true }, 429);
      }
      return json({ error: "The AI could not answer just now." }, 502);
    }
  }
};
