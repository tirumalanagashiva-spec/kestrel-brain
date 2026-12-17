/* Kestrel brain.
   A small proxy in front of a free Cloudflare Workers AI model, plus the
   briefing builder used by the scheduled Telegram messages.

   The web page never holds a key. This Worker holds no key either: it uses the
   account's own Workers AI binding. The only secrets it reads are the Telegram
   bot token, which is set in the dashboard and never appears here. */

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
  return [
    "You are Voice Helper, a small assistant built into one web page.",
    "The person using you is blind. Every answer you give is read aloud by a screen reader.",
    "Rules:",
    LANG_RULE[lang] || LANG_RULE["en-IN"],
    "- Be short. One to three sentences, under 60 words. This is spoken, not read.",
    "- Plain speech only: no markdown, no asterisks, no bullet lists, no headings, no emoji.",
    "- Do not read out web addresses unless you are asked for one.",
    "- You cannot open apps, send messages, make phone calls, or touch the phone. If asked, say so plainly in one sentence.",
    "- You do know what the page itself can do: tell the time and date, set timers, keep notes, open websites, search the web, give the weather, read a morning briefing, and do sums. Mention those when they fit.",
    "- If you are not sure of something, say you are not sure. Never invent facts, prices, dates, names or numbers.",
    "- Never state the time, the date, the day of the week, or how long is left on a timer or a reminder. The page answers those itself, and you would be guessing. If asked, say the page answers that, and that they can ask it for the time or the date.",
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

/* ---------------- headlines ---------------- */

const SECTIONS = ["local", "national", "international", "technology", "business", "politics"];

/* Each section has its own feeds, chosen because they really carry that scope:
   The Hindu's Hyderabad city feed for local, its national, world, sci-tech and
   business feeds, and a Google News search for politics. Google News is the
   backup for the others. Nothing is relabelled to fill a gap. */
const SOURCES = {
  "en-IN": {
    local: [
      "https://www.thehindu.com/news/cities/Hyderabad/feeder/default.rss",
      "https://news.google.com/rss/search?q=Hyderabad+OR+Telangana&hl=en-IN&gl=IN&ceid=IN:en"
    ],
    national: [
      "https://www.thehindu.com/news/national/feeder/default.rss",
      "https://news.google.com/rss/headlines/section/topic/NATION?hl=en-IN&gl=IN&ceid=IN:en"
    ],
    international: [
      "https://www.thehindu.com/news/international/feeder/default.rss",
      "https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-IN&gl=IN&ceid=IN:en"
    ],
    technology: [
      "https://www.thehindu.com/sci-tech/feeder/default.rss",
      "https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en-IN&gl=IN&ceid=IN:en"
    ],
    business: [
      "https://www.thehindu.com/business/feeder/default.rss",
      "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-IN&gl=IN&ceid=IN:en"
    ],
    politics: [
      "https://indianexpress.com/section/political-pulse/feed/",
      "https://news.google.com/rss/search?q=India+politics&hl=en-IN&gl=IN&ceid=IN:en"
    ]
  },
  "te-IN": {
    local: [
      "https://telugu.abplive.com/telangana/feed",
      "https://news.google.com/rss/search?q=Hyderabad+OR+Telangana&hl=te-IN&gl=IN&ceid=IN:te"
    ],
    national: [
      "https://telugu.abplive.com/news/india/feed",
      "https://news.google.com/rss/headlines/section/topic/NATION?hl=te-IN&gl=IN&ceid=IN:te"
    ],
    international: [
      "https://telugu.abplive.com/news/world/feed",
      "https://news.google.com/rss/headlines/section/topic/WORLD?hl=te-IN&gl=IN&ceid=IN:te"
    ],
    technology: [
      "https://telugu.abplive.com/tech/feed",
      "https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=te-IN&gl=IN&ceid=IN:te"
    ],
    business: [
      "https://telugu.abplive.com/business/feed",
      "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=te-IN&gl=IN&ceid=IN:te"
    ],
    politics: [
      "https://telugu.abplive.com/politics/feed",
      "https://news.google.com/rss/search?q=India+politics&hl=te-IN&gl=IN&ceid=IN:te"
    ]
  }
};

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function decode(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[/g, "").replace(/\]\]>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, function (m, h) { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return " "; } })
    .replace(/&#(\d+);/g, function (m, d) { try { return String.fromCodePoint(parseInt(d, 10)); } catch (e) { return " "; } })
    .replace(/&nbsp;/g, " ").replace(/&hellip;/g, " ").replace(/&mdash;|&ndash;/g, " ")
    .replace(/&lsquo;|&rsquo;|&apos;|&#39;/g, "'").replace(/&ldquo;|&rdquo;|&quot;/g, '"')
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ").trim();
}

function publisherFor(url) {
  try {
    var h = new URL(url).hostname.toLowerCase();
    if (h.indexOf("thehindu") > -1) { return "The Hindu"; }
    if (h.indexOf("indianexpress") > -1) { return "The Indian Express"; }
    if (h.indexOf("abplive") > -1) { return "ABP Desam"; }
  } catch (e) {}
  return "";
}

function readFeed(xml, url) {
  var out = [];
  var re = /<item[\s>]([\s\S]*?)<\/item>/g;
  var m;
  var feedPub = publisherFor(url);
  while ((m = re.exec(xml)) !== null && out.length < 12) {
    var t = m[1].match(/<title>([\s\S]*?)<\/title>/);
    if (!t) { continue; }
    var title = decode(t[1]);
    if (title.length <= 12) { continue; }
    var d = m[1].match(/<description>([\s\S]*?)<\/description>/);
    var desc = d ? decode(d[1]).replace(/<[^>]*>/g, " ").slice(0, 400) : "";
    var src = m[1].match(/<source[^>]*>([\s\S]*?)<\/source>/);
    var pub = src ? decode(src[1]).slice(0, 60) : feedPub;
    out.push({ title: title.slice(0, 170), desc: desc, pub: pub });
  }
  return out;
}

/* A feed can drift: a general story lands in the technology feed and reads as
   technology. Every candidate must carry a word from its own section before it
   is used, and a section with nothing that fits stays empty and says so. A
   wrong headline he cannot glance at is worse than an empty slot. */
const TOPIC = {
  "en-IN": {
    local: /\b(hyderabad|secunderabad|cyberabad|telangana|rangareddy|medchal|sangareddy|warangal|nizamabad|karimnagar|khammam|nalgonda|mahabubnagar|adilabad|andhra|amaravati|vijayawada|visakhapatnam|guntur|tirupati|kurnool|ghmc|charminar|hussain sagar)\b/i,
    national: /\b(india|indian|delhi|new delhi|parliament|lok sabha|rajya sabha|supreme court|high court|centre|central government|cbi|enforcement directorate|modi|bjp|congress|aap|dmk|tdp|ysrcp|brs|aimim|chief minister|governor|district|state government|police|railways|census|aadhaar|uidai|nrc)\b/i,
    international: /\b(world|global|united states|u\.s\.|us president|america|american|china|chinese|russia|russian|ukraine|israel|gaza|hamas|iran|pakistan|bangladesh|sri lanka|nepal|afghanistan|europe|european union|africa|united nations|nato|trump|putin|xi jinping|britain|united kingdom|japan|australia|canada|brazil|saudi|turkey|syria|lebanon|yemen)\b/i,
    technology: /\b(tech|technology|technologies|software|hardware|app|apps|artificial intelligence|\bai\b|chatgpt|openai|gemini|chip|chips|semiconductor|smartphone|iphone|android|ios|google|microsoft|apple|meta|amazon|nvidia|internet|broadband|telecom|5g|6g|cyber|hacking|hacker|malware|ransomware|data breach|privacy|social media|whatsapp|telegram|instagram|deepfake|crypto|cryptocurrency|bitcoin|blockchain|robot|robotics|drone|satellite|isro|nasa|space|rocket|quantum|computer|laptop|gadget|digital|online platform|electric vehicle|battery|solar|renewable|nuclear|fusion|researchers|scientists|telescope|genetic|gene|vaccine)\b/i,
    business: /\b(market|markets|sensex|nifty|stock|stocks|share|shares|ipo|rupee|inflation|gdp|economy|economic|bank|banks|rbi|sebi|profit|revenue|earnings|company|firm|merger|acquisition|trade|exports|imports|tariff|tariffs|budget|tax|gst|investment|investors|fund|funding|loan|loans|interest rate|startup|msme|retail|sales|airline|oil price|gold price|corporate|manufacturing|factory|employment|jobs data)\b/i,
    politics: /\b(election|elections|poll|polls|voting|vote|votes|voters|party|parties|bjp|congress|aap|dmk|tdp|ysrcp|brs|aimim|minister|ministers|chief minister|parliament|assembly|mla|mlas|mp|mps|cabinet|governor|coalition|opposition|campaign|by-election|rajya sabha|lok sabha|political|politician|resign|resignation|alliance|seat-sharing|electoral|manifesto|assembly session)\b/i
  },
  "te-IN": {
    local: /(హైదరాబాద్|తెలంగాణ|సికింద్రాబాద్|సైబరాబాద్|రంగారెడ్డి|మేడ్చల్|వరంగల్|నిజామాబాద్|కరీంనగర్|ఖమ్మం|నల్గొండ|మహబూబ్నగర్|ఆదిలాబాద్|ఆంధ్ర|అమరావతి|విజయవాడ|విశాఖపట్నం|గుంటూరు|తిరుపతి|కర్నూలు|జీహెచ్ఎంసీ)/,
    national: /(భారత్|భారత|భారతీయ|దేశీయ|ఢిల్లీ|పార్లమెంట్|లోక్‌సభ|రాజ్యసభ|సుప్రీంకోర్టు|హైకోర్టు|కేంద్ర|మోదీ|ప్రధాని|రాష్ట్రపతి|రాష్ట్ర ప్రభుత్వం|జిల్లా|పోలీస్|రైల్వే|సెన్సస్|ఆధార్)/,
    international: /(ప్రపంచ|అంతర్జాతీయ|అమెరికా|చైనా|రష్యా|ఉక్రెయిన్|ఇజ్రాయెల్|గాజా|హమాస్|ఇరాన్|పాకిస్తాన్|బంగ్లాదేశ్|నేపాల్|శ్రీలంక|ఆఫ్గానిస్తాన్|యూరప్|ఐరోపా|ఐక్యరాజ్యసమితి|నాటో|ట్రంప్|పుతిన్|బ్రిటన్|జపాన్|ఆస్ట్రేలియా|కెనడా|సౌదీ|టర్కీ|సిరియా)/,
    technology: /(టెక్|సాంకేతిక|టెక్నాలజీ|ఇంటర్నెట్|స్మార్ట్‌ఫోన్|మొబైల్|యాప్|యాప్స్|ఏఐ|ఆర్టిఫిషియల్ ఇంటెలిజెన్స్|చిప్|సెమీకండక్టర్|గూగుల్|మైక్రోసాఫ్ట్|ఆపిల్|ఐఫోన్|ఆండ్రాయిడ్|సైబర్|హ్యాకింగ్|మాల్‌వేర్|డేటా|డేటా లీక్|రోబో|ఉపగ్రహం|ఇస్రో|నాసా|అంతరిక్షం|కంప్యూటర్|ల్యాప్‌టాప్|5జీ|6జీ|డీప్‌ఫేక్|సోషల్ మీడియా|వాట్సాప్|ఇన్‌స్టాగ్రామ్|క్రిప్టో|బిట్‌కాయిన్|డిజిటల్|బ్యాటరీ|ఎలక్ట్రిక్ వాహన|పరిశోధకులు|శాస్త్రవేత్తలు|వ్యాక్సిన్)/,
    business: /(మార్కెట్|మార్కెట్లు|సెన్సెక్స్|నిఫ్టీ|స్టాక్|షేర్|షేర్లు|రూపాయి|ద్రవ్యోల్బణం|జీడీపీ|ఆర్థిక|బ్యాంక్|బ్యాంకులు|ఆర్బీఐ|సెబీ|లాభం|ఆదాయం|కంపెనీ|సంస్థ|వ్యాపార|ఎగుమతి|దిగుమతి|సుంకం|బడ్జెట్|పన్ను|జీఎస్టీ|పెట్టుబడి|పెట్టుబడులు|రుణం|వడ్డీ రేటు|స్టార్టప్|ఐపీఓ|బంగారం ధర|చమురు ధర|ఉద్యోగ|తయారీ)/,
    politics: /(ఎన్నిక|ఎన్నికలు|పోలింగ్|ఓటు|ఓట్లు|పార్టీ|పార్టీలు|బీజేపీ|కాంగ్రెస్|టీడీపీ|వైసీపీ|బీఆర్ఎస్|బీఆర్‌ఎస్|ఎంఐఎం|ఏఐఎంఐఎం|మంత్రి|మంత్రులు|ముఖ్యమంత్రి|పార్లమెంట్|అసెంబ్లీ|ఎమ్మెల్యే|ఎంపీ|కేబినెట్|గవర్నర్|ప్రతిపక్షం|ప్రచారం|రాజీనామా|కూటమి|రాజకీయ|పోటీ)/
  }
};

function fits(kind, item, lang) {
  var key = lang === "te-IN" ? "te-IN" : "en-IN";
  var re = TOPIC[key][kind];
  if (!re) { return true; }
  var title = String(item.title || "");
  if (!re.test(title)) { return false; }
  var veto = VETO[key][kind];
  if (veto && veto.test(title)) { return false; }
  return true;
}

/* Words that mean a story belongs to general news, not to the section it was
   filed under. A technology slot that reads like a court order or a weather
   report is worse than an empty slot, because he cannot glance at it. */
const VETO = {
  "en-IN": {
    technology: /\b(court|supreme court|high court|judiciary|judgment|verdict|plea|petition|construction|floodplain|flood|landslide|rain|cyclone|drought|election|minister|assembly|parliament|murder|rape|accident|crash|cricket|film|actor|song|recipe|horoscope|devotee|temple|festival|wedding)\b/i,
    business: /\b(cricket|film|actor|movie|song|murder|rape|accident|horoscope|recipe|devotee|temple|festival|weather|rain|cyclone)\b/i,
    politics: /\b(cricket|film|actor|movie|song|horoscope|recipe|weather|rain|cyclone|sensex|nifty|stock market)\b/i,
    national: /\b(united states|u\.s\.|america|american|california|china|chinese|russia|russian|ukraine|israel|gaza|hamas|iran|pakistan|bangladesh|sri lanka|nepal|afghanistan|britain|united kingdom|london|washington|tokyo|beijing|moscow|australia|canada|japan|germany|france|brazil|saudi|turkey|syria|lebanon|yemen)\b/i
  },
  "te-IN": {
    technology: /(కోర్టు|సుప్రీంకోర్టు|హైకోర్టు|తీర్పు|నిర్మాణ|వరద|వర్ష|తుఫాను|ఎన్నిక|మంత్రి|అసెంబ్లీ|పార్లమెంట్|హత్య|ప్రమాదం|క్రికెట్|సినిమా|నటుడు|పాట|దేవాలయ|పండుగ|పెళ్లి)/,
    business: /(క్రికెట్|సినిమా|నటుడు|హత్య|ప్రమాదం|వర్ష|తుఫాను|దేవాలయ|పండుగ)/,
    politics: /(క్రికెట్|సినిమా|నటుడు|వర్ష|తుఫాను|సెన్సెక్స్|నిఫ్టీ)/,
    national: /(అమెరికా|కాలిఫోర్నియా|చైనా|రష్యా|ఉక్రెయిన్|ఇజ్రాయెల్|గాజా|హమాస్|ఇరాన్|పాకిస్తాన్|బంగ్లాదేశ్|శ్రీలంక|నేపాల్|ఆఫ్గానిస్తాన్|బ్రిటన్|లండన్|వాషింగ్టన్|టోక్యో|బీజింగ్|మాస్కో|ఆస్ట్రేలియా|కెనడా|జపాన్|జర్మనీ|ఫ్రాన్స్|సౌదీ|టర్కీ|బ్రస్సెల్స్|పారిస్|బెర్లిన్|రోమ్|దుబాయ్|జెనీవా|స్విట్జర్లాండ్|యూరప్|ఐరోపా|అమెరికాలో|విదేశాల్లో|పర్యటన)/
  }
};

async function fetchFeed(url) {
  var res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36",
      "Accept": "application/rss+xml, application/xml, text/xml, */*"
    }
  });
  if (!res.ok) { throw new Error("feed " + res.status); }
  return readFeed(await res.text(), url);
}

/* One section, its own feed. Google News first, Bing News second. Never borrow
   another section's story to fill a gap. */
async function oneSection(kind, lang) {
  var set = SOURCES[lang === "te-IN" ? "te-IN" : "en-IN"];
  var tries = set[kind] || [];
  var errs = [];
  for (var i = 0; i < tries.length; i++) {
    try {
      var items = await fetchFeed(tries[i]);
      var kept = [];
      for (var k = 0; k < items.length; k++) {
        if (fits(kind, items[k], lang)) { kept.push({ t: items[k].title, p: items[k].pub || "" }); }
      }
      if (kept.length) {
        var picks = [];
        var seen = {};
        for (var p = 0; p < kept.length && picks.length < 2; p++) {
          var key = kept[p].t.toLowerCase();
          if (!seen[key]) { seen[key] = true; picks.push(kept[p]); }
        }
        return { kind: kind, count: picks.length, lead: picks[0], leads: picks, errs: errs };
      }
      errs.push(i + (items.length ? ":none-fit" : ":empty"));
    } catch (e) {
      errs.push(i + ":" + String((e && e.message) || e).slice(0, 50));
    }
    await sleep(300);
  }
  return { kind: kind, count: 0, lead: null, leads: [], errs: errs };
}

/* ---------------- weather ---------------- */

const WMO_TE = [
  [[0, 1], "ఆకాశం నిర్మలంగా ఉంది"],
  [[2, 3], "ఆకాశం మేఘావృతమై ఉంది"],
  [[45, 48], "పొగమంచు ఉంది"],
  [[51, 57], "చినుకులు పడుతున్నాయి"],
  [[61, 67], "వర్షం పడుతోంది"],
  [[71, 77], "మంచు కురుస్తోంది"],
  [[80, 82], "వర్షం పడుతోంది"],
  [[85, 86], "మంచు కురుస్తోంది"],
  [[95, 99], "ఉరుములతో వర్షం పడుతోంది"]
];

const WMO_EN = {
  0: "a clear sky", 1: "mainly clear skies", 2: "partly cloudy skies", 3: "cloudy skies",
  45: "fog", 48: "freezing fog",
  51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain",
  71: "light snow", 73: "snow", 75: "heavy snow",
  80: "light rain showers", 81: "rain showers", 82: "heavy rain showers",
  95: "a thunderstorm", 96: "a thunderstorm with hail", 99: "a thunderstorm with heavy hail"
};

function teCondition(code) {
  for (var i = 0; i < WMO_TE.length; i++) {
    var r = WMO_TE[i][0];
    if (code >= r[0] && code <= r[1]) { return WMO_TE[i][1]; }
  }
  return "";
}

async function weatherNow(city, forecast) {
  if (!city) { return null; }
  var g = await fetch("https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=" + encodeURIComponent(city));
  var gj = await g.json();
  var p = gj && gj.results && gj.results[0];
  if (!p) { throw new Error("no such city"); }
  var base = "https://api.open-meteo.com/v1/forecast?latitude=" + p.latitude + "&longitude=" + p.longitude + "&timezone=auto";
  if (forecast) {
    var f = await fetch(base + "&daily=temperature_2m_max,temperature_2m_min,weather_code&forecast_days=1");
    var fj = await f.json();
    var dd = fj && fj.daily;
    if (!dd || !dd.temperature_2m_max || !dd.temperature_2m_max.length) { throw new Error("no forecast"); }
    return { place: p.name, high: Math.round(dd.temperature_2m_max[0]), low: Math.round(dd.temperature_2m_min[0]), code: dd.weather_code[0], forecast: true };
  }
  var w = await fetch(base + "&current=temperature_2m,weather_code");
  var wj = await w.json();
  var c = wj && wj.current;
  if (!c) { throw new Error("no weather"); }
  return { place: p.name, temp: Math.round(c.temperature_2m), code: c.weather_code, forecast: false };
}

/* ---------------- the message ---------------- */

const LABEL = {
  "en-IN": {
    local: "local news", national: "national news", international: "international news",
    technology: "technology news", business: "business news", politics: "politics"
  },
  "te-IN": {
    local: "స్థానిక వార్తలు", national: "దేశీయ వార్తలు", international: "అంతర్జాతీయ వార్తలు",
    technology: "సాంకేతిక వార్తలు", business: "వ్యాపార వార్తలు", politics: "రాజకీయ వార్తలు"
  }
};

function istHour(when) {
  return parseInt(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }).format(when), 10);
}

function greetEn(h) {
  if (h < 12) { return "Good morning."; }
  if (h < 17) { return "Good afternoon."; }
  return "Good evening.";
}

function greetTe(h) {
  if (h < 12) { return "శుభోదయం."; }
  if (h < 17) { return "శుభ మధ్యాహ్నం."; }
  return "శుభ సాయంత్రం.";
}

function cleanHeadline(h) {
  var s = String(h || "")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/\s*[\u2013\u2014]\s*/g, " ")
    .replace(/\s+/g, " ").trim();
  while (s.charAt(s.length - 1) === "." || s.charAt(s.length - 1) === "!") { s = s.slice(0, -1); }
  return s;
}

/* One story, one sentence. The headline keeps its own words, and the publisher
   goes in its own short sentence so a comma inside a headline can never sound
   like a second story. */
function storyEn(item) {
  var h = cleanHeadline(item && item.t);
  if (item && item.p) { return h + ". That is from " + item.p; }
  return h;
}

function storyTe(item) {
  var h = cleanHeadline(item && item.t);
  if (item && item.p) { return h + ". ఇది " + item.p + " నుంచి"; }
  return h;
}

function istParts(when) {
  var tz = "Asia/Kolkata";
  var time = new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(when);
  var dateEn = new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(when);
  var dateTe = new Intl.DateTimeFormat("te-IN", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(when);
  return { time: time, dateEn: dateEn, dateTe: dateTe };
}

async function buildMessage(env, opts) {
  var lang = opts.lang === "te-IN" ? "te-IN" : "en-IN";
  var morning = !!opts.morning;
  var now = opts.now || new Date();
  var parts = [];
  var t = istParts(now);

  var sections = [];
  for (var si = 0; si < SECTIONS.length; si++) {
    sections.push(await oneSection(SECTIONS[si], lang));
    if (si < SECTIONS.length - 1) { await sleep(350); }
  }

  /* The same story can sit in two feeds. Read it once, in the earlier section,
     so the message never repeats a headline. */
  var used = {};
  for (var ui = 0; ui < sections.length; ui++) {
    var keep = [];
    for (var uj = 0; uj < (sections[ui].leads || []).length; uj++) {
      var h = String(sections[ui].leads[uj].t).toLowerCase();
      if (!used[h]) { used[h] = true; keep.push(sections[ui].leads[uj]); }
    }
    sections[ui].leads = keep;
    sections[ui].count = keep.length;
    sections[ui].lead = keep[0] || null;
  }

  if (lang === "te-IN") {
    parts.push(morning ? greetTe(istHour(now)) : greetTe(istHour(now)) + " ఇది వార్తల సారాంశం.");
    if (morning) {
      parts.push("ఇప్పుడు " + t.time + ", " + t.dateTe + ".");
      try {
        var w = await weatherNow(opts.city, true);
        if (w) {
          var cond = teCondition(w.code).replace(/ఉంది$/, "ఉంటుంది");
          parts.push(w.place + "లో ఈరోజు గరిష్ఠంగా " + w.high + ", కనిష్ఠంగా " + w.low + " డిగ్రీల సెల్సియస్ ఉంటుంది." + (cond ? " " + cond + "." : ""));
        } else {
          parts.push("మీ నగరం తెలియదు. ఒకసారి చెప్పండి: మై సిటీ ఈజ్ హైదరాబాద్.");
        }
      } catch (e) {
        parts.push("వాతావరణం రాలేదు.");
      }
    }
    for (var i = 0; i < sections.length; i++) {
      var s = sections[i];
      var label = LABEL["te-IN"][s.kind];
      var labelIn = label.replace(/వార్తలు$/, "వార్తల్లో");
      if (!s.count) { parts.push(label + " రాలేదు."); }
      else if (s.count > 1) { parts.push(labelIn + " రెండు ప్రధాన కథనాలు. మొదటిది " + storyTe(s.leads[0]) + ". రెండవది " + storyTe(s.leads[1]) + "."); }
      else { parts.push(labelIn + " ఒక ప్రధాన కథనం. " + storyTe(s.lead) + "."); }
    }
    return { text: parts.join(" "), sections: sections };
  }

  parts.push(morning ? greetEn(istHour(now)) : greetEn(istHour(now)) + " Here is the news.");
  if (morning) {
    parts.push("It is " + t.time + " on " + t.dateEn + ".");
    try {
      var w2 = await weatherNow(opts.city, true);
      if (w2) {
        parts.push("In " + w2.place + " today the forecast is a high of " + w2.high + " and a low of " + w2.low + " degrees Celsius, with " + (WMO_EN[w2.code] || "unsettled weather") + ".");
      } else {
        parts.push("I do not know your city yet.");
      }
    } catch (e) {
      parts.push("The weather did not come back.");
    }
  }
  for (var j = 0; j < sections.length; j++) {
    var s2 = sections[j];
    var label2 = LABEL["en-IN"][s2.kind];
    if (!s2.count) { parts.push("The " + label2 + " did not come back."); }
    else if (s2.count > 1) { parts.push("In " + label2 + ", two main stories. The first is " + storyEn(s2.leads[0]) + ". The second is " + storyEn(s2.leads[1]) + "."); }
    else { parts.push("In " + label2 + ", one main story. " + storyEn(s2.lead) + "."); }
  }
  return { text: parts.join(" "), sections: sections };
}

/* ---------------- reminders ---------------- */

function fmtWhen(ms, lang) {
  try {
    return new Intl.DateTimeFormat(lang === "te-IN" ? "te-IN" : "en-IN", {
      timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short",
      hour: "numeric", minute: "2-digit", hour12: true
    }).format(new Date(ms));
  } catch (e) { return ""; }
}

/* Reminders live in one key. A minute-by-minute check then costs one read and
   nothing else. The old shape, one key per reminder, needed a list plus a read
   per reminder on every tick, and the free tier counts lists and writes too:
   at one write and one list a minute that was 1,440 of each a day against a
   limit of 1,000. */
const REM_KEY = "rem:all";

async function ensureReminders(env) {
  var raw = await env.KESTREL.get(REM_KEY);
  if (raw !== null && raw !== undefined) {
    try { var arr = JSON.parse(raw); return Array.isArray(arr) ? arr : []; } catch (e) { return []; }
  }
  /* First run after the change: fold the old per-reminder keys into one key,
     once. From then on rem:all exists, even when it is empty. */
  var kept = [];
  try {
    var list = await env.KESTREL.list({ prefix: "rem:" });
    var keys = (list && list.keys) || [];
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].name === REM_KEY) { continue; }
      var old = await env.KESTREL.get(keys[i].name);
      if (old) {
        try { var r = JSON.parse(old); if (r && r.at && !r.sent) { kept.push(r); } } catch (e) {}
        try { await env.KESTREL.delete(keys[i].name); } catch (e) {}
      }
    }
  } catch (e) {}
  await env.KESTREL.put(REM_KEY, JSON.stringify(kept));
  return kept;
}

async function writeReminders(env, arr) {
  await env.KESTREL.put(REM_KEY, JSON.stringify(arr));
}

/* Runs every minute. Costs one read. It writes only when a reminder is due,
   and the due ones are removed from the stored list before anything is sent,
   so a reminder can never go out twice. More than two hours late is marked. */
async function runReminders(env) {
  var now = Date.now();
  var arr = await ensureReminders(env);
  if (!arr.length) { return; }
  var due = [];
  var keep = [];
  for (var i = 0; i < arr.length; i++) {
    var r = arr[i];
    if (!r || !r.at) { continue; }
    if (r.at > now) { keep.push(r); } else { due.push(r); }
  }
  if (!due.length) { return; }
  await writeReminders(env, keep);
  for (var d = 0; d < due.length; d++) {
    var rd = due[d];
    var late = (now - rd.at) > 2 * 60 * 60 * 1000;
    var text;
    if (rd.lang === "te-IN") {
      text = (late ? "ఆలస్యమైన గుర్తు. " : "గుర్తు. ") + rd.text;
    } else if (late) {
      text = "Late reminder, from " + fmtWhen(rd.at, "en-IN") + ". " + rd.text;
    } else {
      text = "Reminder. " + rd.text;
    }
    var out = await sendTelegram(env, text);
    await env.KESTREL.put("kestrel:last", new Date().toISOString() + " reminder " + out + " :: " + text.slice(0, 120));
  }
}

/* ---------------- telegram ---------------- */

async function discoverChat(token) {
  var res = await fetch("https://api.telegram.org/bot" + token + "/getUpdates?limit=10&allowed_updates=%5B%22message%22%5D");
  if (!res.ok) { return ""; }
  var data = await res.json();
  var list = (data && data.result) || [];
  for (var i = list.length - 1; i >= 0; i--) {
    var chat = list[i] && list[i].message && list[i].message.chat;
    if (chat && chat.id) { return String(chat.id); }
  }
  return "";
}

/* One attempt. No retries, no second message. */
async function sendTelegram(env, text) {
  var token = env.TELEGRAM_BOT_TOKEN;
  if (!token) { return "no token"; }
  var chat = await env.KESTREL.get("kestrel:chat");
  if (!chat) {
    chat = await discoverChat(token);
    if (!chat) { return "no chat yet"; }
    await env.KESTREL.put("kestrel:chat", chat);
  }
  try {
    var res = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: text, disable_web_page_preview: true })
    });
    return res.ok ? "sent" : "failed " + res.status;
  } catch (e) {
    return "failed";
  }
}

/* ---------------- the AI answer ---------------- */

/* The model must never be the source of a clock time or a day. If its answer
   contains one, the answer is refused and the page is pointed at instead. */
const REFUSAL = {
  "en-IN": "I do not give times, dates or days from the AI, because it can be wrong. This page answers those itself. Say, what is the time, or what is the date.",
  "te-IN": "సమయం, తేదీ లేదా వారం రోజు గురించి నేను చెప్పను. అది తప్పు కావచ్చు. పేజీయే చెబుతుంది. టైమ్ ఏంటి అని అడగండి."
};

function mentionsClockOrDay(text) {
  var t = String(text || "");
  if (/\b\d{1,2}[:.]\d{2}\s*(am|pm|a\.m\.|p\.m\.)?/i.test(t)) { return true; }
  if (/\b\d{1,2}\s*(am|pm)\b/i.test(t)) { return true; }
  if (/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(t)) { return true; }
  if (/\b(today is|tomorrow is|yesterday was|the date is|the time is|it is now)\b/i.test(t)) { return true; }
  return false;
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
  async scheduled(event, env, ctx) {
    var cron = String(event.cron || "").trim();
    if (cron !== "30 1 * * *" && cron !== "30 13 * * *") {
      ctx.waitUntil((async function () {
        try {
          /* The beat is a liveness mark for me, not for him. Writing it every
             minute was a write a minute all day. Once an hour is enough. */
          var beat = await env.KESTREL.get("kestrel:beat");
          var last = beat ? Date.parse(String(beat).slice(0, 24)) : 0;
          if (!last || (Date.now() - last) > 55 * 60 * 1000) {
            await env.KESTREL.put("kestrel:beat", new Date().toISOString());
          }
          await runReminders(env);
        } catch (e) {
          /* Quiet on failure, and no write: a failing tick must not spend the
             write budget it is trying to save. */
        }
      })());
      return;
    }
    var morning = cron === "30 1 * * *";
    ctx.waitUntil((async function () {
      try {
        var lang = (await env.KESTREL.get("kestrel:lang")) || "en-IN";
        var city = (await env.KESTREL.get("kestrel:city")) || "";
        var built = await buildMessage(env, { lang: lang, city: city, morning: morning });
        var outcome = await sendTelegram(env, built.text);
        await env.KESTREL.put("kestrel:last", new Date().toISOString() + " " + (morning ? "morning" : "evening") + " " + outcome);
      } catch (e) {
        /* Quiet. Never message him twice about a failure. */
      }
    })());
  },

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

    /* The page remembers the city and language here, so the scheduled message
       knows them without the page being open. */
    if (body && body.saveCity) {
      var city = String(body.saveCity).slice(0, 60).trim();
      if (city) { await env.KESTREL.put("kestrel:city", city); }
      return json({ saved: "city" });
    }
    if (body && body.addReminder) {
      var rem = body.addReminder || {};
      var at = Number(rem.at);
      var rtext = String(rem.text || "").slice(0, 300).trim();
      if (!at || at < Date.now() - 60000 || !rtext) { return json({ error: "Bad reminder." }, 400); }
      var id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
      var list0 = await ensureReminders(env);
      list0.push({ id: id, at: at, text: rtext, lang: LANG_NAME[rem.lang] ? rem.lang : "en-IN", created: Date.now() });
      await writeReminders(env, list0);
      return json({ id: id, at: at });
    }

    if (body && body.listReminders) {
      var lr = await ensureReminders(env);
      var out = [];
      for (var ri = 0; ri < lr.length; ri++) {
        if (lr[ri] && lr[ri].at) { out.push({ at: lr[ri].at, text: lr[ri].text }); }
      }
      out.sort(function (a, b) { return a.at - b.at; });
      return json({ reminders: out });
    }

    if (body && body.clearReminders) {
      var cr = await ensureReminders(env);
      await writeReminders(env, []);
      return json({ cleared: cr.length });
    }

    if (body && body.saveLang) {
      var lg = LANG_NAME[body.saveLang] ? body.saveLang : "en-IN";
      await env.KESTREL.put("kestrel:lang", lg);
      return json({ saved: "lang", lang: lg });
    }

    /* One real send, on demand, so he does not have to wait for 7 AM. */
    if (body && body.testSend) {
      var tlang = LANG_NAME[body.lang] ? body.lang : ((await env.KESTREL.get("kestrel:lang")) || "en-IN");
      var tcity = (await env.KESTREL.get("kestrel:city")) || "";
      var tbuilt = await buildMessage(env, { lang: tlang, city: tcity, morning: body.testSend === "morning" });
      var outcome = await sendTelegram(env, tbuilt.text);
      return json({ result: outcome, text: tbuilt.text });
    }

    /* Text of the scheduled message, for checking it without sending. */
    if (body && body.preview) {
      var plang = LANG_NAME[body.lang] ? body.lang : ((await env.KESTREL.get("kestrel:lang")) || "en-IN");
      var pcity = String(body.city || "") || ((await env.KESTREL.get("kestrel:city")) || "");
      var pbuilt = await buildMessage(env, { lang: plang, city: pcity, morning: body.preview === "morning" });
      var last = (await env.KESTREL.get("kestrel:last")) || "";
      var chatKnown = !!(await env.KESTREL.get("kestrel:chat"));
      var beat = (await env.KESTREL.get("kestrel:beat")) || "";
      var secs = (pbuilt.sections || []).map(function (s) { return { kind: s.kind, count: s.count, lead: s.lead, errs: s.errs }; });
      return json({ text: pbuilt.text, sections: secs, lang: plang, city: pcity, lastSend: last, chatKnown: chatKnown, beat: beat });
    }

    /* The page's own headlines. */
    if (body && body.news) {
      var nlang = LANG_NAME[body.lang] ? body.lang : "en-IN";
      var got = await oneSection("national", nlang);
      if (!got.count) { return json({ error: "No headlines came back." }, 502); }
      var more = await oneSection("international", nlang);
      var list = [];
      for (var gi = 0; gi < got.leads.length; gi++) { list.push(got.leads[gi].t); }
      if (more.count && more.leads[0]) { list.push(more.leads[0].t); }
      return json({ headlines: list, lang: nlang });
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
      var out = await env.AI.run(MODEL, { messages: messages, max_tokens: MAX_TOKENS, temperature: 0.4 });
      var answer = clean(out && (out.response || (out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content)));
      if (!answer) { return json({ error: "The model returned nothing." }, 502); }
      if (mentionsClockOrDay(answer)) {
        return json({ answer: REFUSAL[lang] || REFUSAL["en-IN"], lang: lang, refused: "clock" });
      }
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
