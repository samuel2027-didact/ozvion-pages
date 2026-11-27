// functions/u/[[name]].js — Ozvion profile share page
// https://ozvion.app/u/<username>

export async function onRequest(context) {
  const { params, env, request } = context;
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

  const stats = await fetchOne(cfg, "profile_follow_stats", `user_id=eq.${profile.id}`, "followers_count,following_count");
  const isPrivate = !!profile.is_private;

  const posts = isPrivate ? [] : await fetchMany(cfg, "posts",
    `user_id=eq.${profile.id}&visibility=eq.public&community_id=not.is.null&order=created_at.desc&limit=12`,
    "id,title,media_type,media_url,thumbnail_url,is_nsfw,is_spoiler,created_at,score,comment_count");

  const handle = safe(profile.username) || username;
  const name = safe(profile.display_name) || handle;
  const avatar = http(profile.avatar_url);
  const banner = http(profile.banner_url);
  const about = safe(profile.about);
  const followers = Number(stats?.followers_count || 0);
  const following = Number(stats?.following_count || 0);
  const memberSince = memberSinceText(profile.created_at);

  const deepLink = `${cfg.appScheme}://u/${encodeURIComponent(handle)}`;
  const pageUrl = `${cfg.siteUrl}/u/${encodeURIComponent(handle)}`;
  const description = isPrivate
    ? `@${handle} is on Ozvion — The Aviation Community.`
    : (about ? trim(about, 160) : `See @${handle}'s spottings and posts on Ozvion.`);

  const postsHtml = isPrivate
    ? `<div class="empty">
         <div class="lock">🔒</div>
         <h2>This account is private</h2>
         <p>Follow @${esc(handle)} in the app to see their posts.</p>
       </div>`
    : posts.length
      ? `<div class="grid">${posts.map(p => postTile(p)).join("")}</div>`
      : `<div class="empty"><h2>No posts yet</h2><p>@${esc(handle)} hasn't posted anything yet.</p></div>`;

  const body = `
    <div class="card">
      <div class="banner" ${banner ? `style="background-image:url('${esc(banner)}')"` : ""}></div>
      <div class="profileHead">
        <img class="avatarLg" src="${esc(avatar || cfg.personFallback)}" alt="" onerror="this.onerror=null;this.src='${cfg.personFallback}'" />
        <div class="names">
          <h1>${esc(name)}</h1>
          <div class="sub">@${esc(handle)}${isPrivate ? ` <span class="pill">Private</span>` : ""}</div>
        </div>
      </div>
      ${about && !isPrivate ? `<p class="about">${esc(trim(about, 400))}</p>` : ""}
      <div class="stats">
        <div><b>${fmt(followers)}</b><span>Followers</span></div>
        <div><b>${fmt(following)}</b><span>Following</span></div>
        ${memberSince ? `<div><b>${esc(memberSince)}</b><span>Member</span></div>` : ""}
      </div>
      ${ctaBlock(cfg, `See @${esc(handle)} in <strong>Ozvion</strong>`, "Follow · Chat · Live streams")}
    </div>
    <h3 class="sectionTitle">${isPrivate ? "Posts" : "Recent posts"}</h3>
    ${postsHtml}`;

  return page(cfg, {
    title: `${name} (@${handle}) — Ozvion`,
    description,
    image: avatar || `${cfg.siteUrl}/og-default.png`,
    url: pageUrl,
    deepLink,
    body,
  });
}

/* ---------------- Shared helpers (same in /o/) ---------------- */

function config(env) {
  const siteUrl = String(env.SITE_URL || "https://ozvion.app").replace(/\/$/, "");
  const httpsOnly = (v) => (/^https:\/\//i.test(String(v || "")) ? String(v) : "");
  return {
    supabaseUrl: String(env.SUPABASE_URL || "").replace(/\/$/, ""),
    key: String(env.SUPABASE_SERVICE_ROLE_KEY || ""),
    siteUrl,
    webUrl: String(env.WEB_URL || "https://ozvion.com").replace(/\/$/, ""),
    appScheme: String(env.APP_SCHEME || "ozvion"),
    appIcon: String(env.APP_ICON_URL || `${siteUrl}/app-icon.png`),
    storeUrl: httpsOnly(env.IOS_APP_STORE_URL) || httpsOnly(env.ANDROID_PLAY_STORE_URL),
    planeFallback: svgUri(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='#F25A1F'/><path d='M52 32 14 16l6 14-6 2 6 2-6 14z' fill='white'/></svg>`),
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

function postTile(p) {
  const sensitive = p.is_nsfw || p.is_spoiler;
  const img = http(p.thumbnail_url) || (p.media_type === "image" ? http(String(p.media_url || "").split(",")[0]) : "");
  const media = img
    ? `<div class="thumb${sensitive ? " blur" : ""}" style="background-image:url('${esc(img)}')">${p.media_type === "video" ? `<span class="badge">Video</span>` : ""}${sensitive ? `<span class="badge warn">${p.is_nsfw ? "NSFW" : "Spoiler"}</span>` : ""}</div>`
    : `<div class="thumb text"><span>${esc(trim(safe(p.title), 60))}</span></div>`;
  return `<a class="tile" href="/p/${esc(p.id)}">
    ${media}
    <div class="tileBody">
      <div class="tileTitle">${esc(trim(safe(p.title), 70))}</div>
      <div class="tileMeta">▲ ${fmt(p.score || 0)} · 💬 ${fmt(p.comment_count || 0)} · ${esc(timeAgo(p.created_at))}</div>
    </div>
  </a>`;
}

function ctaBlock(cfg, headline, sub) {
  return `<div class="cta">
    <div class="ctaHeadline">${headline}</div>
    <div class="ctaSub">${sub}</div>
    <a class="btn btn-cta" href="#" data-open>Open in Ozvion</a>
    ${cfg.storeUrl
      ? `<a class="ctaStore" href="${esc(cfg.storeUrl)}" rel="noopener">Don't have the app? Download it free →</a>`
      : `<div class="ctaStore" id="comingSoon">Coming soon to the App Store</div>`}
  </div>`;
}

function page(cfg, { title, description, image, url, deepLink, body }) {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0E141D" />
  <title>${esc(title)}</title>
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="${esc(image)}" />
  <meta property="og:url" content="${esc(url)}" />
  <meta property="og:type" content="profile" />
  <meta property="og:site_name" content="Ozvion — The Aviation Community" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${esc(image)}" />
  <style>${CSS}</style>
</head>
<body>
  <div class="topBanner">
    <div class="topInner">
      <a class="brand" href="${esc(cfg.siteUrl)}">
        <img class="appIcon" src="${esc(cfg.appIcon)}" alt="" onerror="this.onerror=null;this.src='${cfg.planeFallback}'" />
        <div><div class="brandName">Ozvion</div><div class="brandSub">The Aviation Community</div></div>
      </a>
      <a class="btn btn-primary" href="#" data-open>Open app</a>
    </div>
  </div>
  <div class="wrap">${body}
    <div class="footer">Ozvion — The Aviation Community</div>
  </div>
  <div class="floatingBar">
    <div class="floatInner">
      <img class="appIcon" src="${esc(cfg.appIcon)}" alt="" onerror="this.onerror=null;this.src='${cfg.planeFallback}'" />
      <div class="floatText"><p>Open in Ozvion</p><p>The full experience is in the app</p></div>
      <a class="btn btn-primary" href="#" data-open>Open</a>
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
          if (cs) { cs.scrollIntoView({ behavior: 'smooth', block: 'center' }); cs.style.color = '#FF7A3C'; }
        }, 1400);
      }
      document.querySelectorAll('[data-open]').forEach(function(el){ el.addEventListener('click', smartOpen); });
    })();
  </script>
</body>
</html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" },
  });
}

function notFound(cfg, heading) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="theme-color" content="#0E141D" />
<title>Not found — Ozvion</title><style>${CSS}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px;gap:12px}</style></head>
<body><h1 style="font-size:22px">${esc(heading)}</h1>
<p style="color:var(--text-tertiary);max-width:320px">It may have been removed. Discover more aviation content on Ozvion.</p>
<a class="btn btn-primary" href="${esc(cfg.webUrl || cfg.siteUrl)}">Visit Ozvion</a></body></html>`;
  return new Response(html, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function plain(msg, status) {
  return new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

function safe(v) { return v === null || v === undefined ? "" : String(v).trim(); }
function http(v) { const s = safe(v); return /^https?:\/\//.test(s) ? s : ""; }
function trim(s, n) { s = safe(s).replace(/\s+/g, " "); return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…"; }
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
function svgUri(svg) { return `data:image/svg+xml,${svg.replace(/#/g, "%23").replace(/"/g, "'")}`; }
function fmt(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(n);
}
function timeAgo(iso) {
  const d = new Date(iso); if (isNaN(d)) return "";
  const s = Math.max(0, Math.floor((Date.now() - d) / 1000));
  for (const [u, sec] of [["y", 31536000], ["mo", 2592000], ["d", 86400], ["h", 3600], ["m", 60]]) {
    const v = Math.floor(s / sec); if (v >= 1) return `${v}${u} ago`;
  }
  return "just now";
}
function memberSinceText(iso) {
  const d = new Date(iso); if (isNaN(d)) return "";
  return d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

const CSS = `
:root{--bg:#0E141D;--card:#121A24;--elev:#17212E;--chip:rgba(255,255,255,.06);--text:#F2F5F9;
--text-secondary:rgba(190,201,214,.85);--text-tertiary:rgba(148,161,178,.6);--accent:#F25A1F;--accent-soft:#FF7A3C;
--border:rgba(255,255,255,.07);--font:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
*{box-sizing:border-box;margin:0;padding:0}
html{background:var(--bg)}
body{font-family:var(--font);color:var(--text);-webkit-font-smoothing:antialiased;min-height:100vh;
background:radial-gradient(ellipse 700px 420px at 50% -10%,rgba(242,90,31,.07),transparent 65%),var(--bg)}
a{color:inherit}
.wrap{max-width:640px;margin:0 auto;padding:0 16px}
.topBanner{position:sticky;top:0;z-index:100;background:rgba(14,20,29,.85);backdrop-filter:blur(18px) saturate(1.3);
-webkit-backdrop-filter:blur(18px) saturate(1.3);border-bottom:1px solid var(--border)}
.topInner{max-width:640px;margin:0 auto;height:60px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;align-items:center;gap:10px;text-decoration:none}
.appIcon{width:36px;height:36px;border-radius:9px;object-fit:cover;flex-shrink:0}
.brandName{font-size:15px;font-weight:800;letter-spacing:-.02em}
.brandSub{font-size:11.5px;color:var(--text-tertiary)}
.btn{appearance:none;border:0;font-family:var(--font);cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;
justify-content:center;gap:8px;white-space:nowrap;transition:transform .12s ease,box-shadow .15s ease}
.btn:active{transform:scale(.97)}
.btn-primary{background:linear-gradient(135deg,var(--accent),var(--accent-soft));color:#fff;border-radius:999px;padding:9px 18px;
font-size:13.5px;font-weight:800;box-shadow:0 4px 18px rgba(242,90,31,.3)}
.btn-cta{width:100%;background:linear-gradient(135deg,var(--accent),var(--accent-soft));color:#fff;font-weight:800;border-radius:999px;
padding:16px 28px;font-size:16px;box-shadow:0 8px 30px rgba(242,90,31,.35),inset 0 1px 0 rgba(255,255,255,.18)}
.card{margin-top:16px;background:var(--card);border:1px solid var(--border);border-radius:18px;overflow:hidden;
box-shadow:0 22px 60px rgba(0,0,0,.45);animation:enter .5s cubic-bezier(.16,1,.3,1) both}
@keyframes enter{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
.banner{height:140px;background:linear-gradient(135deg,#0D1730,#04101F);background-size:cover;background-position:center}
.profileHead{display:flex;align-items:flex-end;gap:14px;padding:0 16px;margin-top:-38px}
.avatarLg{width:84px;height:84px;border-radius:999px;object-fit:cover;border:4px solid var(--card);background:var(--elev);flex-shrink:0}
.commIcon{border-radius:22px}
.names{padding-bottom:6px;min-width:0}
.names h1{font-size:22px;font-weight:800;letter-spacing:-.02em;line-height:1.15;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sub{font-size:13.5px;color:var(--text-tertiary);margin-top:2px;display:flex;align-items:center;gap:6px}
.pill{font-size:10.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;padding:3px 9px;border-radius:999px;
background:var(--chip);border:1px solid var(--border);color:var(--text-secondary)}
.about{padding:14px 16px 0;color:var(--text-secondary);font-size:14.5px;line-height:1.55;white-space:pre-wrap}
.stats{display:flex;gap:0;margin:16px 16px 4px;border:1px solid var(--border);border-radius:14px;overflow:hidden}
.stats div{flex:1;padding:12px 8px;text-align:center;display:flex;flex-direction:column;gap:2px}
.stats div+div{border-left:1px solid var(--border)}
.stats b{font-size:16px;font-weight:800}
.stats span{font-size:11.5px;color:var(--text-tertiary)}
.cta{padding:20px 16px;display:flex;flex-direction:column;align-items:center;gap:10px;
background:linear-gradient(180deg,rgba(242,90,31,.05),transparent 70%)}
.ctaHeadline{font-size:15px;font-weight:700;text-align:center}
.ctaHeadline strong{color:var(--accent-soft)}
.ctaSub{font-size:12px;color:var(--text-tertiary);margin-top:-4px}
.ctaStore{font-size:13px;color:var(--text-tertiary);text-decoration:none;padding:4px 10px;transition:color .3s}
.sectionTitle{margin:24px 4px 10px;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-tertiary)}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
.tile{display:flex;flex-direction:column;background:var(--card);border:1px solid var(--border);border-radius:14px;overflow:hidden;
text-decoration:none;transition:transform .15s ease,border-color .15s ease}
.tile:hover{transform:translateY(-2px);border-color:rgba(255,255,255,.14)}
.thumb{position:relative;aspect-ratio:4/3;background:#000 center/cover no-repeat}
.thumb.blur{filter:blur(18px) brightness(.6)}
.thumb.text{background:linear-gradient(135deg,#1A2536,#101722);display:flex;align-items:center;justify-content:center;padding:14px}
.thumb.text span{font-size:14px;font-weight:800;text-align:center;color:var(--text-secondary)}
.badge{position:absolute;left:8px;bottom:8px;font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;
padding:4px 8px;border-radius:999px;background:rgba(0,0,0,.6);color:#fff}
.badge.warn{left:auto;right:8px;background:rgba(255,71,87,.85)}
.tileBody{padding:10px 11px 12px}
.tileTitle{font-size:13.5px;font-weight:700;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tileMeta{margin-top:6px;font-size:11.5px;color:var(--text-tertiary)}
.empty{background:var(--card);border:1px solid var(--border);border-radius:18px;padding:36px 20px;text-align:center;
display:flex;flex-direction:column;align-items:center;gap:8px}
.empty h2{font-size:17px;font-weight:800}
.empty p{font-size:13.5px;color:var(--text-tertiary)}
.lock{width:58px;height:58px;border-radius:999px;background:var(--chip);border:1px solid var(--border);display:flex;
align-items:center;justify-content:center;font-size:24px;margin-bottom:4px}
.footer{text-align:center;font-size:12px;font-weight:700;color:var(--text-tertiary);padding:28px 0 120px}
.floatingBar{position:fixed;left:0;right:0;bottom:0;z-index:90;padding:12px 16px calc(env(safe-area-inset-bottom,8px) + 12px);
background:rgba(14,20,29,.9);backdrop-filter:blur(18px) saturate(1.3);-webkit-backdrop-filter:blur(18px) saturate(1.3);
border-top:1px solid var(--border)}
.floatInner{max-width:640px;margin:0 auto;display:flex;align-items:center;gap:10px}
.floatText{flex:1;min-width:0}
.floatText p:first-child{font-size:13px;font-weight:800}
.floatText p:last-child{font-size:11.5px;color:var(--text-tertiary)}
@media (min-width:768px){.floatingBar{display:none}.footer{padding-bottom:40px}.grid{grid-template-columns:repeat(3,1fr)}}
`;
