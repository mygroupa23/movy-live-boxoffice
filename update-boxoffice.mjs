// Movy.cam Automatic Daily Box Office Updater (Node 20+ | Zero npm packages needed)
// Uses: TMDB + OMDb (4 Keys) + Bright Data SERP API -> Generates daily-boxoffice.json
import fs from "node:fs";

const TMDB_KEY = "ada98b50f7b4c3152189c0e1afe2ca4c";
const OMDB_KEYS = ["37d5ca64", "c4177cfd", "9416ac06", "51ecbed7"];
const BD_API_KEY = process.env.BRIGHTDATA_API_KEY || "";
const BD_ZONE = process.env.BRIGHTDATA_ZONE || "";
const OUTPUT_FILE = "daily-boxoffice.json";
const MAX_DAILY_MOVIES = 8;

function getIstDateInfo() {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(ist.getUTCDate()).padStart(2, "0");
  const hh = String(ist.getUTCHours()).padStart(2, "0");
  const min = String(ist.getUTCMinutes()).padStart(2, "0");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return {
    dateKey: `${yyyy}-${mm}-${dd}`,
    label: `${ist.getUTCDate()} ${months[ist.getUTCMonth()]} ${yyyy} • ${hh}:${min} IST`,
    hourIst: ist.getUTCHours()
  };
}

async function fetchJsonSafe(url, options = {}, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOmdbData(imdbId, title, year) {
  for (const key of OMDB_KEYS) {
    const q = imdbId
      ? `i=${encodeURIComponent(imdbId)}`
      : `t=${encodeURIComponent(title)}${year ? `&y=${encodeURIComponent(year)}` : ""}`;
    const d = await fetchJsonSafe(`https://www.omdbapi.com/?apikey=${key}&${q}`, {}, 7000);
    if (d && d.Response === "True") return d;
    if (d && d.Error && !/limit|invalid/i.test(d.Error)) return null;
  }
  return null;
}

async function queryBrightDataSerp(query) {
  if (!BD_API_KEY || !BD_ZONE) return null;
  const googleUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&gl=in&hl=en&brd_json=1`;
  const raw = await fetchJsonSafe(
    "https://api.brightdata.com/request",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${BD_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ zone: BD_ZONE, url: googleUrl, format: "raw" })
    },
    20000
  );
  if (!raw) return null;
  if (typeof raw.body === "string") {
    try { return JSON.parse(raw.body); } catch { return null; }
  }
  return raw;
}

function extractCrore(text, patterns) {
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const val = parseFloat(String(m[1]).replace(/,/g, ""));
      if (!isNaN(val) && val > 0 && val < 5000) return Number(val.toFixed(2));
    }
  }
  return 0;
}

function detectSourceInfo(organic) {
  const priority = [
    { re: /sacnilk\.com/i, name: "Sacnilk" },
    { re: /bollywoodhungama\.com/i, name: "Bollywood Hungama" },
    { re: /koimoi\.com/i, name: "Koimoi" },
    { re: /pinkvilla\.com/i, name: "Pinkvilla" },
    { re: /boxofficeindia\.com/i, name: "Box Office India" },
    { re: /imdb\.com/i, name: "IMDb" }
  ];
  for (const p of priority) {
    const hit = organic.find(item => p.re.test(item.link || item.url || ""));
    if (hit) return { name: p.name, url: hit.link || hit.url };
  }
  return { name: "Trade Reports", url: "" };
}

function parseSerpBoxOffice(serp, movieTitle) {
  const organic = Array.isArray(serp?.organic) ? serp.organic : [];
  const titleTokens = movieTitle.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(w => w.length >= 3);

  const relevant = organic.filter(item => {
    const blob = `${item.title || ""} ${item.description || ""} ${item.link || ""}`.toLowerCase();
    if (!titleTokens.length) return true;
    return titleTokens.some(tok => blob.includes(tok));
  });

  const combined = relevant.map(x => `${x.title || ""}. ${x.description || ""}`).join(" | ");
  const source = detectSourceInfo(relevant.length ? relevant : organic);

  const indiaNetCr = extractCrore(combined, [
    /(?:india\s*net(?:\s*collection)?|domestic\s*net)[^0-9]{0,22}(?:₹|rs\.?|inr)?\s*(\d+(?:[.,]\d+)?)\s*(?:cr|crore)/i,
    /(?:₹|rs\.?)\s*(\d+(?:[.,]\d+)?)\s*(?:cr|crore)\s*(?:india\s*net|net\s*in\s*india)/i,
    /total\s*(?:india\s*)?net[^0-9]{0,18}(?:₹|rs\.?)?\s*(\d+(?:[.,]\d+)?)\s*(?:cr|crore)/i
  ]);

  const worldwideCr = extractCrore(combined, [
    /(?:worldwide(?:\s*gross|\s*collection)?|global\s*(?:gross|box\s*office))[^0-9]{0,22}(?:₹|rs\.?|inr)?\s*(\d+(?:[.,]\d+)?)\s*(?:cr|crore)/i,
    /(?:₹|rs\.?)\s*(\d+(?:[.,]\d+)?)\s*(?:cr|crore)\s*(?:worldwide|globally)/i
  ]);

  const todayCr = extractCrore(combined, [
    /(?:day\s*\d+|today|early\s*estimates?)[^0-9]{0,28}(?:₹|rs\.?|inr)?\s*(\d+(?:[.,]\d+)?)\s*(?:cr|crore)/i,
    /earned\s*(?:around\s*)?(?:₹|rs\.?)\s*(\d+(?:[.,]\d+)?)\s*(?:cr|crore)\s*(?:india\s*net\s*)?on\s*(?:its\s*)?(?:day|\d+(?:st|nd|rd|th)\s*day)/i
  ]);

  const budgetCr = extractCrore(combined, [
    /budget[^0-9]{0,18}(?:₹|rs\.?|inr)?\s*(\d+(?:[.,]\d+)?)\s*(?:cr|crore)/i
  ]);

  const dayMatch = combined.match(/\bday\s*(\d{1,2})\b/i);
  const dayNum = dayMatch ? parseInt(dayMatch[1], 10) : 0;

  return { indiaNetCr, worldwideCr, todayCr, budgetCr, dayNum, source };
}

function loadPreviousRecords() {
  try {
    if (!fs.existsSync(OUTPUT_FILE)) return { dateKey: "", map: {} };
    const old = JSON.parse(fs.readFileSync(OUTPUT_FILE, "utf8"));
    const map = {};
    (old.movies || []).forEach(m => {
      if (m && m.title) map[m.title.toLowerCase().trim()] = m;
    });
    return { dateKey: old.dateKey || "", map };
  } catch {
    return { dateKey: "", map: {} };
  }
}

async function main() {
  const ist = getIstDateInfo();
  const prevState = loadPreviousRecords();
  const isNewDay = prevState.dateKey !== ist.dateKey;

  // 1. Discover currently playing theatrical movies in India via TMDB
  const nowIn = await fetchJsonSafe(
    `https://api.tmdb.org/3/movie/now_playing?region=IN&page=1&api_key=${TMDB_KEY}`
  );
  const candidates = (nowIn?.results || [])
    .filter(m => m && m.title)
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
    .slice(0, MAX_DAILY_MOVIES);

  const updatedMovies = [];

  for (const m of candidates) {
    const year = String(m.release_date || "").slice(0, 4);
    const details = await fetchJsonSafe(
      `https://api.tmdb.org/3/movie/${m.id}?append_to_response=external_ids&api_key=${TMDB_KEY}`
    );
    const imdbId = details?.external_ids?.imdb_id || "";
    const omdb = await fetchOmdbData(imdbId, m.title, year);
    const key = m.title.toLowerCase().trim();
    const prev = prevState.map[key] || null;

    // 2. Fetch live Indian Box Office figures via Bright Data SERP API
    const serp = await queryBrightDataSerp(`${m.title} ${year} box office collection Sacnilk India net worldwide`);
    const bo = parseSerpBoxOffice(serp, m.title);

    const tmdbRevCr = details?.revenue ? Number(((details.revenue * 84) / 1e7).toFixed(2)) : 0;
    const tmdbBudCr = details?.budget ? Number(((details.budget * 84) / 1e7).toFixed(2)) : 0;

    const indiaNetCr = Math.max(bo.indiaNetCr || 0, prev?.indiaNetCr || 0);
    const worldwideCr = Math.max(bo.worldwideCr || 0, tmdbRevCr, prev?.worldwideCr || 0, indiaNetCr ? Number((indiaNetCr * 1.18).toFixed(2)) : 0);
    const budgetCr = bo.budgetCr || tmdbBudCr || prev?.budgetCr || 0;
    const todayCr = bo.todayCr || (isNewDay ? 0 : (prev?.todayCr || 0));

    const prevCr = isNewDay ? (prev?.todayCr || 0) : (prev?.prevCr || 0);
    const wwPrevCr = isNewDay ? (prev?.worldwideCr || 0) : (prev?.wwPrevCr || 0);

    // Only include titles that have real box office data
    if (indiaNetCr <= 0 && worldwideCr <= 0) continue;

    const indiaGrossCr = indiaNetCr > 0 ? Number((indiaNetCr * 1.18).toFixed(2)) : 0;
    const overseasCr = (worldwideCr > indiaGrossCr && indiaGrossCr > 0) ? Number((worldwideCr - indiaGrossCr).toFixed(2)) : 0;
    const ratio = budgetCr > 0 && worldwideCr > 0 ? worldwideCr / budgetCr : 0;

    let verdict = "Running";
    if (ratio >= 3) verdict = "All-Time Blockbuster";
    else if (ratio >= 2) verdict = "Super Hit";
    else if (ratio >= 1.3) verdict = "Hit";
    else if (ratio >= 0.85) verdict = "Steady Run";
    else if (ratio > 0) verdict = "Below Average";

    let trendHint = "flat";
    if (todayCr > 0 && prevCr > 0) {
      trendHint = todayCr > prevCr ? "up" : (todayCr < prevCr ? "down" : "flat");
    } else if (worldwideCr > wwPrevCr && wwPrevCr > 0) {
      trendHint = "up";
    }

    updatedMovies.push({
      title: m.title,
      year,
      imdb: imdbId || omdb?.imdbID || "",
      refId: m.id,
      type: "movie",
      indiaNetCr,
      indiaGrossCr,
      overseasCr,
      todayCr,
      prevCr,
      worldwideCr,
      wwPrevCr,
      budgetCr,
      dayLabel: bo.dayNum > 0 ? `Day ${bo.dayNum} Live` : "In Theatres Live",
      runStatus: "Running in Theatres",
      verdict,
      livePending: ist.hourIst < 22,
      trendHint,
      sourceName: bo.source.name,
      sourceUrl: bo.source.url
    });
  }

  // Keep previous valid records if API returned fewer than 4 entries
  if (updatedMovies.length < 4) {
    const seen = new Set(updatedMovies.map(x => x.title.toLowerCase()));
    for (const oldItem of Object.values(prevState.map)) {
      if (!seen.has(oldItem.title.toLowerCase())) {
        updatedMovies.push(oldItem);
        seen.add(oldItem.title.toLowerCase());
      }
      if (updatedMovies.length >= MAX_DAILY_MOVIES) break;
    }
  }

  // Auto-rank by Top Today Live Collection -> Top Worldwide Gross
  updatedMovies.sort((a, b) => (b.todayCr - a.todayCr) || (b.worldwideCr - a.worldwideCr));

  const payload = {
    dateKey: ist.dateKey,
    updatedLabel: ist.label,
    totalTracked: updatedMovies.length,
    movies: updatedMovies
  };

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(payload, null, 2), "utf8");
  console.log(`Updated ${OUTPUT_FILE} with ${updatedMovies.length} movies at ${ist.label}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
