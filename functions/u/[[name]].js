// functions/u/[[name]].js — Ozvion profile share page
// https://ozvion.app/u/<username>

export async function onRequest(context) {
  const { params, env } = context;
  const cfg = config(env);

  const raw = Array.isArray(params?.name) ? params.name[0] : params?.name;
  const username = String(raw || "").trim().replace(/^@/, "");
  // Only real usernames: nothing else may reach the Supabase query.
  if (!/^[A-Za-z0-9_.]{1,30}$/.test(username)) return notFound(cfg, "This account doesn't exist");
  if (!cfg.supabaseUrl || !cfg.key) return plain("Missing Supabase env vars", 500);

  const profile = await fetchOne(cfg, "profiles",
    `username=eq.${encodeURIComponent(username)}&is_content_visible=eq.true`,
    "id,username,display_name,about,avatar_url,banner_url,is_private,created_at");
  if (!profile) return notFound(cfg, "This account doesn't exist");

  const isPrivate = !!profile.is_private;
  const postFilter = `user_id=eq.${profile.id}&visibility=eq.public&community_id=not.is.null`;

  const [followers, following, postCount, posts] = await Promise.all([
    countRows(cfg, "follows", `following_id=eq.${profile.id}`),
    countRows(cfg, "follows", `follower_id=eq.${profile.id}`),
    countRows(cfg, "posts", postFilter),
    isPrivate ? [] : fetchMany(cfg, "posts", `${postFilter}&order=created_at.desc&limit=12`,
      "id,title,media_type,media_url,thumbnail_url,is_nsfw,is_spoiler,created_at,score,comment_count"),
  ]);

  const handle = safe(profile.username) || username;
  const name = safe(profile.display_name) || handle;
  const avatar = http(profile.avatar_url);
  const banner = http(profile.banner_url);
  const about = safe(profile.about);
  const joined = monthYear(profile.created_at);

  const deepLink = `${cfg.appScheme}://u/${encodeURIComponent(handle)}`;
  const pageUrl = `${cfg.siteUrl}/u/${encodeURIComponent(handle)}`;
  const description = isPrivate
    ? `@${handle} is on Ozvion — The Aviation Community.`
    : (about ? trim(about, 160) : `See @${handle}'s spottings and posts on Ozvion.`);

  const postsHtml = isPrivate
    ? `<div class="empty">
         <div class="lock">${ICON.lock}</div>
         <h2>This account is private</h2>
         <p>Follow @${esc(handle)} in the app to see their posts.</p>
       </div>`
    : postsSection(cfg, posts, "No posts yet", `@${esc(handle)} hasn't posted anything yet.`, `See all posts by @${handle} in Ozvion`);

  const body = `
    <div class="layout">
      <div class="card group">
        <section class="heroCard">
          <div class="banner" ${banner ? `style="background-image:url('${esc(banner)}')"` : ""}></div>
          <div class="head">
            <img class="avatarLg" src="${esc(avatar || cfg.personFallback)}" alt="" onerror="this.onerror=null;this.src='${cfg.personFallback}'" />
            <div class="names">
              <h1>${esc(name)}</h1>
              <div class="sub">
                ${name !== handle ? `<span>@${esc(handle)}</span>` : ""}
                ${isPrivate ? `<span class="pill">${ICON.lock}Private</span>` : ""}
              </div>
              ${joined ? `<div class="meta">${ICON.calendar}Joined ${esc(joined)}</div>` : ""}
            </div>
            <a class="btn btn-primary headCta" href="#" data-open>Follow in Ozvion</a>
          </div>
        </section>
        <aside class="side">
          <div class="sideCard">
            <div class="sideBody">
              <div class="sideTitle">About @${esc(handle)}</div>
              ${about && !isPrivate ? `<p class="about">${linkify(esc(trim(about, 400)))}</p>` : ""}
              ${statBlock([
                postCount !== null && [fmt(postCount), plural(postCount, "Post", "Posts")],
                [fmt(followers || 0), plural(followers, "Follower", "Followers")],
                [fmt(following || 0), "Following"],
              ])}
            </div>
            ${ctaBlock(cfg, `See @${esc(handle)} in <strong>Ozvion</strong>`, "Follow · Chat · Live streams")}
          </div>
          ${promoCard(cfg)}
        </aside>
      </div>
      <section class="feedCol">
        <div class="sectionHead">
          <h3 class="sectionTitle">${isPrivate ? "Posts" : "Recent posts"}</h3>
        </div>
        ${postsHtml}
      </section>
    </div>`;

  return page(cfg, {
    title: `${name} (@${handle}) — Ozvion`,
    description,
    image: avatar || `${cfg.siteUrl}/og-default.png`,
    url: pageUrl,
    deepLink,
    ogType: "profile",
    body,
  });
}

/* ---------------- Shared helpers (same in /u/ and /o/) ---------------- */

function config(env) {
  const siteUrl = String(env.SITE_URL || "https://ozvion.app").replace(/\/$/, "");
  const httpsOnly = (v) => (/^https:\/\//i.test(String(v || "")) ? String(v) : "");
  return {
    supabaseUrl: String(env.SUPABASE_URL || "").replace(/\/$/, ""),
    key: String(env.SUPABASE_SERVICE_ROLE_KEY || ""),
    siteUrl,
    webUrl: String(env.WEB_URL || "https://ozvion.com").replace(/\/$/, ""),
    appScheme: String(env.APP_SCHEME || "ozvion"),
    // APP_ICON_URL is "NVT" in Cloudflare: only accept a real https link.
    appIcon: httpsOnly(env.APP_ICON_URL) || `${siteUrl}/app-icon.png`,
    storeUrl: httpsOnly(env.IOS_APP_STORE_URL) || httpsOnly(env.ANDROID_PLAY_STORE_URL),
    logoFallback: svgUri(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='#2459F5'/><path d='M45 18 25 31l7 2v8l5-4 7 6z' fill='white'/></svg>`),
    personFallback: svgUri(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='32' fill='#1C2836'/><circle cx='32' cy='25' r='11' fill='#6B7A8F'/><path d='M12 56c3-12 12-17 20-17s17 5 20 17z' fill='#6B7A8F'/></svg>`),
  };
}

async function fetchMany(cfg, table, filter, select) {
  const url = `${cfg.supabaseUrl}/rest/v1/${table}?${filter}&select=${encodeURIComponent(select)}`;
  const res = await fetch(url, {
    headers: { apikey: cfg.key, Authorization: `Bearer ${cfg.key}`, Accept: "application/json" },
  });
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

async function fetchOne(cfg, table, filter, select) {
  const rows = await fetchMany(cfg, table, `${filter}&limit=1`, select);
  return rows[0] || null;
}

// Exact row count without downloading rows (PostgREST HEAD + count=exact).
async function countRows(cfg, table, filter) {
  try {
    const res = await fetch(`${cfg.supabaseUrl}/rest/v1/${table}?${filter}&select=*`, {
      method: "HEAD",
      headers: { apikey: cfg.key, Authorization: `Bearer ${cfg.key}`, Prefer: "count=exact" },
    });
    const total = String(res.headers.get("content-range") || "").split("/")[1];
    const n = parseInt(total, 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

const ICON = {
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>`,
  up: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 4.5 4.5 13h4.5v6.5h6V13h4.5z"/></svg>`,
  comment: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20 12a7.5 7.5 0 0 1-11 6.6L4.5 20l1.3-4.2A7.5 7.5 0 1 1 20 12z"/></svg>`,
  play: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l10.5-6.5z"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  stack: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><rect x="7.5" y="7.5" width="12" height="12" rx="2.5"/><path d="M4.5 15.5v-9a2 2 0 0 1 2-2h9"/></svg>`,
  arrow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
};

function postTile(p) {
  const sensitive = p.is_nsfw || p.is_spoiler;
  const isVideo = p.media_type === "video";
  const photos = p.media_type === "image" ? mediaList(p.media_url) : [];
  const img = http(p.thumbnail_url) || photos[0] || "";
  const title = trim(safe(p.title), 80) || "Untitled post";
  const media = img
    ? `<div class="thumb${sensitive ? " blur" : ""}" style="background-image:url('${esc(img)}')"></div>`
    : `<div class="thumb text"><span>${esc(trim(safe(p.title), 60))}</span></div>`;
  return `<a class="tile" href="/p/${esc(p.id)}">
    <div class="thumbWrap">
      ${media}
      ${isVideo ? `<span class="playDot" aria-label="Video">${ICON.play}</span>` : ""}
      ${photos.length > 1 ? `<span class="playDot" aria-label="${photos.length} photos">${ICON.stack}</span>` : ""}
      ${sensitive ? `<span class="warnTag">${p.is_nsfw ? "NSFW" : "Spoiler"}</span>` : ""}
    </div>
    <div class="tileBody">
      <div class="tileTitle">${esc(title)}</div>
      <div class="tileMeta">
        <span class="m">${ICON.up}${fmt(p.score || 0)}</span>
        <span class="m">${ICON.comment}${fmt(p.comment_count || 0)}</span>
        <span class="ago">${esc(timeAgo(p.created_at))}</span>
      </div>
    </div>
  </a>`;
}

function postsSection(cfg, posts, emptyTitle, emptyText, moreLabel) {
  if (!posts.length) {
    return `<div class="empty"><h2>${emptyTitle}</h2><p>${emptyText}</p></div>`;
  }
  const more = posts.length >= 12
    ? `<a class="moreBtn" href="#" data-open>${esc(moreLabel)} ${ICON.arrow}</a>`
    : "";
  return `<div class="grid">${posts.map(postTile).join("")}</div>${more}`;
}

function statBlock(items) {
  return `<div class="stats">${items
    .filter(Boolean)
    .map(([value, label]) => `<div><b>${value}</b><span>${label}</span></div>`)
    .join("")}</div>`;
}

function ctaBlock(cfg, headline, sub) {
  return `<div class="cta" id="mainCta">
    <div class="ctaHeadline">${headline}</div>
    <div class="ctaSub">${sub}</div>
    <a class="btn btn-cta" href="#" data-open>Open in Ozvion</a>
    ${cfg.storeUrl
      ? `<a class="ctaStore" href="${esc(cfg.storeUrl)}" rel="noopener">Don't have the app? Download it free →</a>`
      : `<div class="ctaStore" id="comingSoon">Coming soon to the App Store</div>`}
  </div>`;
}

function promoCard(cfg) {
  return `<div class="promo">
    <img class="promoLogo" src="${esc(cfg.appIcon)}" alt="" onerror="this.onerror=null;this.src='${cfg.logoFallback}'" />
    <div class="promoTitle">Ozvion for iPhone</div>
    <p class="promoText">Spottings, airline communities and live streams from the runway — all in one app.</p>
    ${cfg.storeUrl
      ? `<a class="btn btn-primary promoBtn" href="${esc(cfg.storeUrl)}" rel="noopener">Download on the App Store</a>`
      : `<div class="promoSoon">Coming soon to the App Store</div>`}
  </div>`;
}

function headLinks() {
  return `<link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />
  <link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />`;
}

function page(cfg, { title, description, image, url, deepLink, ogType, body }) {
  const logo = (cls) =>
    `<img class="${cls}" src="${esc(cfg.appIcon)}" alt="Ozvion" onerror="this.onerror=null;this.src='${cfg.logoFallback}'" />`;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0E141D" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  ${headLinks()}
  <link rel="canonical" href="${esc(url)}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="${esc(image)}" />
  <meta property="og:url" content="${esc(url)}" />
  <meta property="og:type" content="${esc(ogType || "website")}" />
  <meta property="og:site_name" content="Ozvion — The Aviation Community" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${esc(image)}" />
  <style>${CSS}</style>
</head>
<body>
  <header class="topBanner">
    <div class="topInner">
      <a class="brand" href="${esc(cfg.siteUrl)}">
        ${logo("appIcon")}
        <div><div class="brandName">Ozvion</div><div class="brandSub">The Aviation Community</div></div>
      </a>
      <a class="btn btn-primary" href="#" data-open>Open app</a>
    </div>
  </header>
  <main class="wrap">${body}
    <footer class="footer">
      ${logo("footerLogo")}
      <div class="footerName">Ozvion</div>
      <div class="footerSub">The Aviation Community</div>
      <a class="footerLink" href="${esc(cfg.webUrl)}">ozvion.com</a>
      <div class="footerCopy">© ${new Date().getFullYear()} Ozvion</div>
    </footer>
  </main>
  <div class="floatingBar" id="floatingBar" aria-hidden="true">
    <div class="floatInner">
      ${logo("appIcon")}
      <div class="floatText"><p>Open in Ozvion</p><p>The full experience is in the app</p></div>
      <a class="btn btn-primary" href="#" data-open>Open</a>
      <button class="floatClose" id="floatClose" aria-label="Dismiss">${ICON.close}</button>
    </div>
  </div>
  <script>
    (function(){
      var DEEP_LINK = ${JSON.stringify(deepLink)};
      var STORE_URL = ${JSON.stringify(cfg.storeUrl)};
      function smartOpen(e){
        e.preventDefault();
        var left = false;
        var onHide = function(){ left = true; };
        document.addEventListener('visibilitychange', onHide, { once: true });
        window.location.href = DEEP_LINK;
        setTimeout(function(){
          document.removeEventListener('visibilitychange', onHide);
          if (left || document.hidden) return;
          if (STORE_URL) { window.location.href = STORE_URL; return; }
          var cs = document.getElementById('comingSoon');
          if (cs) { cs.scrollIntoView({ behavior: 'smooth', block: 'center' }); cs.classList.add('flash'); }
        }, 1400);
      }
      document.querySelectorAll('[data-open]').forEach(function(el){ el.addEventListener('click', smartOpen); });

      // Floating bar: only once the main button has scrolled out of view.
      var bar = document.getElementById('floatingBar');
      var cta = document.getElementById('mainCta');
      var dismissed = false;
      try { dismissed = sessionStorage.getItem('oz_bar_closed') === '1'; } catch (_) {}
      if (bar && cta && !dismissed && 'IntersectionObserver' in window) {
        new IntersectionObserver(function(entries){
          var out = !entries[0].isIntersecting && entries[0].boundingClientRect.top < 0;
          bar.classList.toggle('show', out && !dismissed);
          bar.setAttribute('aria-hidden', out ? 'false' : 'true');
        }).observe(cta);
      }
      var close = document.getElementById('floatClose');
      if (close) close.addEventListener('click', function(){
        dismissed = true;
        bar.classList.remove('show');
        try { sessionStorage.setItem('oz_bar_closed', '1'); } catch (_) {}
      });
    })();
  </script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    },
  });
}

function notFound(cfg, heading) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="theme-color" content="#0E141D" />
<title>Not found — Ozvion</title>${headLinks()}<style>${CSS}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px;gap:14px}</style></head>
<body><img class="nfLogo" src="${esc(cfg.appIcon)}" alt="Ozvion" onerror="this.onerror=null;this.src='${cfg.logoFallback}'" />
<h1 style="font-size:22px;letter-spacing:-.02em">${esc(heading)}</h1>
<p style="color:var(--text-tertiary);max-width:320px;font-size:14.5px;line-height:1.5">It may have been removed or renamed. Discover more aviation content on Ozvion.</p>
<a class="btn btn-primary" href="${esc(cfg.siteUrl)}">Visit Ozvion</a></body></html>`;
  return new Response(html, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function plain(msg, status) {
  return new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

// #tags → /t/<tag>, @names → /u/<name>. Input must already be HTML-escaped.
function linkify(escaped) {
  return String(escaped)
    .replace(/(^|[^\p{L}\p{N}_&\/;])#([\p{L}\p{N}_]{2,50})/gu, (m, pre, tag) =>
      /\p{L}/u.test(tag) ? `${pre}<a class="rt" href="/t/${encodeURIComponent(tag.toLowerCase())}">#${tag}</a>` : m)
    .replace(/(^|[^\p{L}\p{N}_.@\/])@([A-Za-z0-9_.]{1,30})/gu, (m, pre, name) => {
      const clean = name.replace(/\.+$/, "");
      if (!clean) return m;
      const rest = name.slice(clean.length);
      return `${pre}<a class="rt" href="/u/${encodeURIComponent(clean)}">@${clean}</a>${rest}`;
    });
}

function safe(v) { return v === null || v === undefined ? "" : String(v).trim(); }
// media_url holds one link, a comma list ("a,b") or a JSON array ('["a","b"]').
function mediaList(v) {
  const s = safe(v);
  if (!s) return [];
  let list = null;
  if (s.startsWith("[")) {
    try { const j = JSON.parse(s); if (Array.isArray(j)) list = j.map(safe); } catch (_) {}
  }
  if (!list) list = s.split(",").map((x) => x.trim());
  return list.filter((x) => /^https?:\/\//.test(x));
}
function http(v) { const s = safe(v); return /^https?:\/\//.test(s) ? s : ""; }
function trim(s, n) { s = safe(s).replace(/\s+/g, " "); return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…"; }
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
// Fully encoded, so it is safe inside onerror="...'...'" attributes.
function svgUri(svg) { return `data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, "%27")}`; }
function fmt(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(n);
}
function plural(n, one, many) { return Number(n) === 1 ? one : many; }
function timeAgo(iso) {
  const d = new Date(iso); if (isNaN(d)) return "";
  const s = Math.max(0, Math.floor((Date.now() - d) / 1000));
  for (const [u, sec] of [["y", 31536000], ["mo", 2592000], ["d", 86400], ["h", 3600], ["m", 60]]) {
    const v = Math.floor(s / sec); if (v >= 1) return `${v}${u} ago`;
  }
  return "just now";
}
function monthYear(iso) {
  const d = new Date(iso); if (isNaN(d)) return "";
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

const CSS = `
:root{--bg:#0E141D;--card:#121A24;--elev:#17212E;--chip:rgba(255,255,255,.06);--text:#F2F5F9;
--text-secondary:rgba(190,201,214,.88);--text-tertiary:rgba(148,161,178,.66);--accent:#F25A1F;--accent-soft:#FF7A3C;
--brand:#2459F5;--border:rgba(255,255,255,.07);--border-strong:rgba(255,255,255,.12);
--font:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
*{box-sizing:border-box;margin:0;padding:0}
html{background:var(--bg)}
body{font-family:var(--font);color:var(--text);-webkit-font-smoothing:antialiased;min-height:100vh;
background:radial-gradient(ellipse 760px 420px at 50% -8%,rgba(36,89,245,.10),transparent 65%),var(--bg)}
a{color:inherit}
.rt{color:var(--accent-soft);font-weight:700;text-decoration:none}
.rt:hover{text-decoration:underline}
.avatarLg.tagIcon{display:flex;align-items:center;justify-content:center;font-size:44px;font-weight:900;color:#fff;border-radius:24px;
background:linear-gradient(135deg,var(--accent),var(--accent-soft))}
svg{display:block}
.wrap{max-width:640px;margin:0 auto;padding:0 16px}

/* Top bar */
.topBanner{position:sticky;top:0;z-index:100;background:rgba(14,20,29,.82);backdrop-filter:blur(18px) saturate(1.4);
-webkit-backdrop-filter:blur(18px) saturate(1.4);border-bottom:1px solid var(--border)}
.topInner{max-width:640px;margin:0 auto;height:60px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;align-items:center;gap:10px;text-decoration:none;min-width:0}
.appIcon{width:36px;height:36px;border-radius:9px;object-fit:cover;flex-shrink:0;
box-shadow:0 0 0 1px rgba(255,255,255,.08),0 4px 14px rgba(36,89,245,.35)}
.brandName{font-size:15px;font-weight:800;letter-spacing:-.02em}
.brandSub{font-size:11.5px;color:var(--text-tertiary);white-space:nowrap}

/* Buttons */
.btn{appearance:none;border:0;font-family:var(--font);cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;
justify-content:center;gap:8px;white-space:nowrap;transition:transform .12s ease,box-shadow .15s ease,filter .15s ease}
.btn:active{transform:scale(.97)}
.btn:hover{filter:brightness(1.06)}
.btn-primary{background:linear-gradient(135deg,var(--accent),var(--accent-soft));color:#fff;border-radius:999px;padding:9px 18px;
font-size:13.5px;font-weight:800;box-shadow:0 4px 18px rgba(242,90,31,.28)}
.btn-cta{width:100%;background:linear-gradient(135deg,var(--accent),var(--accent-soft));color:#fff;font-weight:800;border-radius:999px;
padding:16px 28px;font-size:16px;box-shadow:0 8px 30px rgba(242,90,31,.32),inset 0 1px 0 rgba(255,255,255,.18)}

/* Header card */
.card{margin-top:16px;background:var(--card);border:1px solid var(--border);border-radius:20px;overflow:hidden;
box-shadow:0 22px 60px rgba(0,0,0,.45);animation:enter .5s cubic-bezier(.16,1,.3,1) both}
@keyframes enter{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
.banner{position:relative;height:150px;background-color:#0C1628;background-size:cover;background-position:center;
background-image:radial-gradient(ellipse 60% 90% at 15% 10%,rgba(36,89,245,.55),transparent 70%),
radial-gradient(ellipse 55% 80% at 95% 100%,rgba(242,90,31,.28),transparent 70%),
linear-gradient(135deg,#0F1D3A,#0A111D)}
.banner::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,transparent 55%,rgba(18,26,36,.55))}
.head{padding:0 18px}
.avatarLg{position:relative;z-index:1;display:block;width:92px;height:92px;margin-top:-46px;border-radius:999px;object-fit:cover;
border:4px solid var(--card);background:var(--elev);box-shadow:0 8px 24px rgba(0,0,0,.35)}
.commIcon{border-radius:24px}
.head h1{margin-top:12px;font-size:24px;font-weight:800;letter-spacing:-.025em;line-height:1.15;word-break:break-word}
.sub{margin-top:3px;font-size:14px;color:var(--text-tertiary);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pill{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;
padding:3px 9px 3px 7px;border-radius:999px;background:var(--chip);border:1px solid var(--border);color:var(--text-secondary)}
.pill svg{width:12px;height:12px}
.meta{margin-top:10px;display:flex;align-items:center;gap:6px;font-size:13px;color:var(--text-tertiary)}
.meta svg{width:15px;height:15px}
.about{margin-top:12px;color:var(--text-secondary);font-size:14.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.stats{display:flex;margin:16px 0 18px;background:rgba(255,255,255,.025);border:1px solid var(--border);border-radius:14px;overflow:hidden}
.stats div{flex:1;padding:12px 6px;text-align:center;display:flex;flex-direction:column;gap:3px;min-width:0}
.stats div+div{border-left:1px solid var(--border)}
.stats b{font-size:17px;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.stats span{font-size:11.5px;color:var(--text-tertiary)}

/* CTA */
.cta{padding:20px 18px 18px;display:flex;flex-direction:column;align-items:center;gap:10px;border-top:1px solid var(--border);
background:linear-gradient(180deg,rgba(242,90,31,.06),transparent 75%)}
.ctaHeadline{font-size:15px;font-weight:700;text-align:center}
.ctaHeadline strong{color:var(--accent-soft)}
.ctaSub{font-size:12px;color:var(--text-tertiary);margin-top:-4px;text-align:center}
.ctaStore{font-size:13px;color:var(--text-tertiary);text-decoration:none;padding:4px 10px;transition:color .3s}
.ctaStore.flash{color:var(--accent-soft)}

/* Posts */
.sectionHead{display:flex;align-items:baseline;justify-content:space-between;margin:26px 4px 12px}
.sectionTitle{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-tertiary)}
.sectionCount{font-size:12px;color:var(--text-tertiary)}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
.tile{display:flex;flex-direction:column;background:var(--card);border:1px solid var(--border);border-radius:16px;overflow:hidden;
text-decoration:none;transition:transform .15s ease,border-color .15s ease;animation:enter .5s cubic-bezier(.16,1,.3,1) both}
.tile:hover{transform:translateY(-2px);border-color:var(--border-strong)}
.tile:active{transform:scale(.985)}
.thumbWrap{position:relative;aspect-ratio:4/3;overflow:hidden;background:#05080C}
.thumb{position:absolute;inset:0;background:center/cover no-repeat}
.thumb.blur{filter:blur(18px) brightness(.6);transform:scale(1.15)}
.thumb.text{background:linear-gradient(135deg,#1A2536,#101722);display:flex;align-items:center;justify-content:center;padding:14px}
.thumb.text span{font-size:14px;font-weight:800;text-align:center;color:var(--text-secondary);line-height:1.3}
.playDot{position:absolute;top:8px;right:8px;width:28px;height:28px;border-radius:999px;display:flex;align-items:center;justify-content:center;
background:rgba(0,0,0,.5);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);color:#fff;border:1px solid rgba(255,255,255,.18)}
.playDot svg{width:13px;height:13px;margin-left:2px}
.warnTag{position:absolute;left:8px;top:8px;font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;
padding:4px 8px;border-radius:999px;background:rgba(255,71,87,.9);color:#fff}
.tileBody{padding:10px 12px 12px;display:flex;flex-direction:column;gap:7px;flex:1}
.tileTitle{font-size:13.5px;font-weight:700;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tileMeta{margin-top:auto;display:flex;align-items:center;gap:10px;font-size:11.5px;color:var(--text-tertiary);font-variant-numeric:tabular-nums}
.tileMeta .m{display:inline-flex;align-items:center;gap:4px}
.tileMeta svg{width:13px;height:13px}
.tileMeta .ago{margin-left:auto;white-space:nowrap}
.moreBtn{margin-top:12px;display:flex;align-items:center;justify-content:center;gap:8px;padding:14px;border-radius:14px;
background:var(--card);border:1px solid var(--border);font-size:14px;font-weight:700;text-decoration:none;color:var(--text-secondary)}
.moreBtn svg{width:16px;height:16px}
.empty{background:var(--card);border:1px solid var(--border);border-radius:18px;padding:38px 22px;text-align:center;
display:flex;flex-direction:column;align-items:center;gap:8px}
.empty h2{font-size:17px;font-weight:800}
.empty p{font-size:13.5px;color:var(--text-tertiary);line-height:1.5}
.lock{width:60px;height:60px;border-radius:999px;background:var(--chip);border:1px solid var(--border);display:flex;
align-items:center;justify-content:center;color:var(--text-secondary);margin-bottom:6px}
.lock svg{width:26px;height:26px}

/* Footer */
.footer{display:flex;flex-direction:column;align-items:center;gap:4px;padding:40px 0 calc(env(safe-area-inset-bottom,0px) + 110px);text-align:center}
.footerLogo{width:40px;height:40px;border-radius:11px;margin-bottom:6px;opacity:.95}
.footerName{font-size:14px;font-weight:800}
.footerSub{font-size:12px;color:var(--text-tertiary)}
.footerLink{margin-top:8px;font-size:12.5px;font-weight:700;color:var(--text-secondary);text-decoration:none}
.footerCopy{font-size:11.5px;color:var(--text-tertiary);opacity:.7}
.nfLogo{width:64px;height:64px;border-radius:16px;box-shadow:0 10px 30px rgba(36,89,245,.35)}

/* Floating bar (mobile, after scrolling past the main button) */
.floatingBar{position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 12px);z-index:90;
transform:translateY(140%);opacity:0;transition:transform .35s cubic-bezier(.16,1,.3,1),opacity .25s ease;pointer-events:none}
.floatingBar.show{transform:none;opacity:1;pointer-events:auto}
.floatInner{max-width:616px;margin:0 auto;display:flex;align-items:center;gap:10px;padding:10px 10px 10px 12px;border-radius:18px;
background:rgba(23,33,46,.9);backdrop-filter:blur(20px) saturate(1.4);-webkit-backdrop-filter:blur(20px) saturate(1.4);
border:1px solid var(--border-strong);box-shadow:0 14px 40px rgba(0,0,0,.5)}
.floatText{flex:1;min-width:0}
.floatText p:first-child{font-size:13.5px;font-weight:800}
.floatText p:last-child{font-size:11.5px;color:var(--text-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.floatClose{appearance:none;border:0;background:var(--chip);color:var(--text-tertiary);width:28px;height:28px;border-radius:999px;
display:flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0}
.floatClose svg{width:12px;height:12px}

@media (min-width:768px){
  .floatingBar{display:none}
  .footer{padding-bottom:48px}
  .grid{grid-template-columns:repeat(3,1fr)}
  .banner{height:190px}
}
/* Mobile: hero + about read as one card (unchanged look). Desktop pieces stay hidden. */
.group{padding:0}
.heroCard,.sideCard{background:transparent}
.head .names{min-width:0}
.sideBody{padding:0 18px}
.sideTitle,.headCta,.promo{display:none}

/* ===== Desktop (Reddit-style: wide header, content left, sticky About right) ===== */
@media (min-width:1024px){
  .topInner{max-width:1120px;padding:0 24px}
  .wrap{max-width:1120px;padding:0 24px}
  .layout{display:grid;grid-template-columns:minmax(0,1fr) 320px;grid-template-areas:"hero hero" "feed side";
    column-gap:24px;align-items:start;margin-top:20px}
  .group{display:contents}
  .heroCard,.sideCard,.promo{background:var(--card);border:1px solid var(--border);border-radius:20px;overflow:hidden;
    box-shadow:0 18px 50px rgba(0,0,0,.35)}
  .heroCard{grid-area:hero;animation:enter .5s cubic-bezier(.16,1,.3,1) both}
  .banner{height:220px}
  .head{display:flex;align-items:flex-end;gap:20px;padding:0 28px 24px}
  .avatarLg{width:120px;height:120px;margin-top:-56px;flex-shrink:0;border-width:5px}
  .commIcon,.avatarLg.tagIcon{border-radius:30px}
  .avatarLg.tagIcon{font-size:58px}
  .head h1{margin-top:0;font-size:32px}
  .head .names{flex:1;padding-bottom:2px}
  .sub{font-size:15px}
  .headCta{display:inline-flex;padding:12px 22px;font-size:14.5px;margin-bottom:6px}
  .side{grid-area:side;position:sticky;top:84px;display:flex;flex-direction:column;gap:16px;margin-top:24px}
  .sideBody{padding:20px 20px 0}
  .sideTitle{display:block;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-tertiary)}
  .side .about{margin-top:10px;font-size:14px}
  .side .stats{margin:16px 0 20px}
  .side .cta{padding:18px 20px 20px}
  .side .ctaHeadline{font-size:14px}
  .side .btn-cta{padding:13px 22px;font-size:15px}
  .promo{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:20px;
    background:radial-gradient(ellipse 120% 90% at 0% 0%,rgba(36,89,245,.22),transparent 60%),var(--card)}
  .promoLogo{width:48px;height:48px;border-radius:12px;box-shadow:0 8px 24px rgba(36,89,245,.4);margin-bottom:4px}
  .promoTitle{font-size:16px;font-weight:800;letter-spacing:-.01em}
  .promoText{font-size:13px;line-height:1.5;color:var(--text-secondary)}
  .promoSoon{margin-top:4px;font-size:12px;font-weight:700;color:var(--text-tertiary);padding:7px 12px;border-radius:999px;
    background:var(--chip);border:1px solid var(--border)}
  .promoBtn{margin-top:4px}
  .feedCol{grid-area:feed;min-width:0}
  .feedCol .sectionHead{margin-top:26px}
  .grid{grid-template-columns:repeat(3,1fr);gap:14px}
  .footer{padding:56px 0 48px}
}
@media (min-width:1280px){
  .layout{grid-template-columns:minmax(0,1fr) 340px}
}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;
