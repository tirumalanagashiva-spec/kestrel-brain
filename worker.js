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

/* Headlines for the briefing. Google News RSS, no key, read here on the server
   because a feed has no CORS headers for the page to read it directly. */
const FEEDS = {
  "en-IN": [
    "https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en",
    "https://timesofindia.indiatimes.com/rssfeedstopstories.cms",
    "https://feeds.feedburner.com/ndtvnews-top-stories",
    "https://www.bing.com/news/search?q=india&format=rss"
  ],
  "te-IN": [
    "https://news.google.com/rss?hl=te-IN&gl=IN&ceid=IN:te",
    "https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en",
    "https://timesofindia.indiatimes.com/rssfeedstopstories.cms"
  ],
  "hi-IN": [
    "https://news.google.com/rss?hl=hi-IN&gl=IN&ceid=IN:hi",
    "https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en",
    "https://timesofindia.indiatimes.com/rssfeedstopstories.cms"
  ]
};

function decode(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[/g, "").replace(/\]\]>/g, "")
    .replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ").trim();
}

function readFeed(xml) {
  var out = [];
  var re = /<item[\s>]([\s\S]*?)<\/item>/g;
  var m;
  while ((m = re.exec(xml)) !== null && out.length < 6) {
    var t = m[1].match(/<title>([\s\S]*?)<\/title>/);
    if (!t) { continue; }
    var title = decode(t[1]);
    if (title.length > 12) { out.push(title.slice(0, 160)); }
  }
  return out;
}

async function headlines(lang) {
  var list = FEEDS[lang] || FEEDS["en-IN"];
  var tried = [];
  for (var i = 0; i < list.length; i++) {
    try {
      var res = await fetch(list[i], {
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36",
          "Accept": "application/rss+xml, application/xml, text/xml, */*"
        },
        cf: { cacheTtl: 900, cacheEverything: true }
      });
      if (!res.ok) { tried.push(i + ":" + res.status); continue; }
      var xml = await res.text();
      var items = readFeed(xml);
      if (items.length) { return { items: items, source: list[i], tried: tried }; }
      tried.push(i + ":empty");
    } catch (e) {
      tried.push(i + ":" + String((e && e.message) || e).slice(0, 40));
    }
  }
  return { items: [], source: "", tried: tried };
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

    /* The briefing's headline part. */
    if (body && body.news) {
      var nlang = LANG_NAME[body.lang] ? body.lang : "en-IN";
      try {
        var feed = await headlines(nlang);
        if (!feed.items.length) {
          return json({ error: "No headlines came back.", tried: feed.tried }, 502);
        }
        return json({ headlines: feed.items.slice(0, 2), lang: nlang, source: feed.source, tried: feed.tried });
      } catch (err) {
        return json({ error: "The news feed could not be read." }, 502);
      }
    }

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
