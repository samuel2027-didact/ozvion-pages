// functions/p/[[id]].js — Ozvion share page (v2, app-style redesign)

export async function onRequest(context) {
  const { params, env, request } = context;

  // ---------- Input ----------
  // [[id]] vangt ook /p/<id>/<titel> op: dan is params.id een array.
  const rawId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const rawStr = String(rawId || "").trim();
  // Only a real UUID or a short code (base62, max 11): nothing else may reach
  // the Supabase query (this function uses the service-role key).
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawStr);
  const isCode = !isUuid && /^[0-9A-Za-z]{1,11}$/.test(rawStr);
  const id = isUuid ? rawStr.toLowerCase() : rawStr;
  if (!isUuid && !isCode) {
    return notFoundPage(String(env.APP_NAME || "Ozvion"), String(env.SITE_URL || "https://ozvion.app"), String(env.WEB_URL || "https://ozvion.com"));
  }

  const supabaseUrl = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || "");
  if (!supabaseUrl) return text("Missing SUPABASE_URL env var", 500);
  if (!serviceRoleKey) return text("Missing SUPABASE_SERVICE_ROLE_KEY env var", 500);

  // ---------- Site/App config ----------
  const siteUrl = String(env.SITE_URL || "https://ozvion.app").replace(/\/$/, "");
  const webUrl = String(env.WEB_URL || "https://ozvion.com").replace(/\/$/, "");

  const appScheme = String(env.APP_SCHEME || "ozvion");
  const appName = String(env.APP_NAME || "Ozvion");

  // APP_ICON_URL staat in Cloudflare op "NVT": alleen een echte https-link telt.
  const appIconUrl = /^https:\/\//i.test(String(env.APP_ICON_URL || "")) ? String(env.APP_ICON_URL) : `${siteUrl}/app-icon.png`;
  const iosAppId = String(env.IOS_APP_ID || "");
  // Alleen echte links (eerder stond hier "NVT", wat /p/NVT opleverde).
  const httpsOnly = (v) => (/^https:\/\//i.test(String(v || "")) ? String(v) : "");
  const iosStoreUrl = httpsOnly(env.IOS_APP_STORE_URL);
  const androidStoreUrl = httpsOnly(env.ANDROID_PLAY_STORE_URL);


  // ---------- Fetch Post ----------
  const postColumns =
    "id,title,body,thumbnail_url,media_url,media_type,is_nsfw,is_spoiler,link_url,created_at,user_id,community_id";
  // Door moderatie verwijderde posts niet publiek tonen.
  let post = await fetchOne({
    supabaseUrl,
    serviceRoleKey,
    table: "posts",
    filter: `${isUuid ? `id=eq.${id}` : `short_code=eq.${id}`}&visibility=eq.public`,
    select: `${postColumns},short_code`,
  });
  // Old database without short_code yet: old UUID links keep working.
  if (!post && isUuid) {
    post = await fetchOne({
      supabaseUrl, serviceRoleKey, table: "posts",
      filter: `id=eq.${id}&visibility=eq.public`, select: postColumns,
    });
  }
  if (!post) return notFoundPage(appName, siteUrl, webUrl);

  // ---------- Readable URL: /p/<code>/<title-slug> ----------
  const shortCode = safeText(post.short_code);
  const slug = slugify(post.title);
  const canonicalPath = shortCode ? `/p/${shortCode}${slug ? `/${slug}` : ""}` : `/p/${post.id}`;
  let requestPath = new URL(request.url).pathname.replace(/\/+$/, "");
  try { requestPath = decodeURIComponent(requestPath); } catch {}
  if (shortCode && requestPath !== canonicalPath) {
    return Response.redirect(`${siteUrl}${canonicalPath}`, 301);
  }
  const pageUrl = `${siteUrl}${canonicalPath}`;
  const deepLink = `${appScheme}://p/${encodeURIComponent(post.id)}`;

  // ---------- Fetch Profile + Community ----------
  const profile = post.user_id
    ? await fetchOne({
        supabaseUrl,
        serviceRoleKey,
        table: "profiles",
        filter: `id=eq.${post.user_id}`,
        select: "id,username,display_name,full_name,avatar_url",
      })
    : null;

  const community = post.community_id
    ? await fetchOne({
        supabaseUrl,
        serviceRoleKey,
        table: "communities",
        filter: `id=eq.${post.community_id}`,
        select: "id,name,handle,icon_url,banner_url,description,member_count,created_at",
      })
    : null;

  // ---------- Derived fields ----------
  const title = safeText(post.title) || appName;
  const isNsfw = !!post.is_nsfw;
  const isSpoiler = !!post.is_spoiler;
  const isSensitive = isNsfw || isSpoiler;

  const description = buildDescription(post.body, isNsfw, isSpoiler);

  const hero = pickHero(post, siteUrl);

  // Never leak NSFW/spoiler media into link previews.
  const ogImage = isSensitive
    ? `${siteUrl}/og-default.png`
    : hero.poster || `${siteUrl}/og-default.png`;

  const username =
    safeText(profile?.display_name) ||
    safeText(profile?.username) ||
    safeText(profile?.full_name) ||
    "Ozvion member";

  const userAvatar = pickFirstHttp(profile?.avatar_url);

  const communityName = safeText(community?.name) || appName;
  const communityHandle = normalizeHandle(safeText(community?.handle), communityName);
  const communityIcon = pickFirstHttp(community?.icon_url);
  const communityUrl = joinUrl(siteUrl, safeText(community?.handle));
  // Desktop sidebar (Reddit-style "About community").
  const communityBanner = pickFirstHttp(community?.banner_url);
  const communityAbout = safeText(community?.description);
  const communityMembers = Number(community?.member_count || 0);
  const communityCreated = (() => {
    const d = new Date(community?.created_at);
    return isNaN(d) ? "" : d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
  })();
  const fmtCount = (n) => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K" : String(n);

  const createdAt = safeText(post.created_at);
  const timeAgoText = createdAt ? timeAgo(createdAt) : "";

  const storeUrl = iosStoreUrl || androidStoreUrl || "";

  // Inline SVG fallbacks (no more broken "?" icons if PNGs are missing)
  const planeFallback = svgDataUri(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='%23F25A1F'/><path d='M52 32 14 16l6 14-6 2 6 2-6 14z' fill='white'/></svg>`
  );
  const personFallback = svgDataUri(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='32' fill='%231C2836'/><circle cx='32' cy='25' r='11' fill='%236B7A8F'/><path d='M12 56c3-12 12-17 20-17s17 5 20 17z' fill='%236B7A8F'/></svg>`
  );

  const heroHtml = renderHero(hero, post.media_type, isNsfw, isSpoiler);

  const videoMeta =
    hero.type === "video" && !isSensitive && hero.url
      ? `
  <meta property="og:video" content="${escapeHtml(hero.url)}" />
  <meta property="og:video:secure_url" content="${escapeHtml(hero.url)}" />
  <meta property="og:video:type" content="video/mp4" />`
      : "";

  // ---------- HTML ----------
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />
  <link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <meta name="theme-color" content="#0E141D" />
  <title>${escapeHtml(title)} — ${escapeHtml(appName)}</title>

  <!-- Open Graph -->
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:image" content="${escapeHtml(ogImage)}" />
  <link rel="canonical" href="${escapeHtml(pageUrl)}" />
  <meta property="og:url" content="${escapeHtml(pageUrl)}" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="${escapeHtml(appName)} — The Aviation Community" />${videoMeta}

  <!-- Twitter -->
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />

  ${
    iosAppId
      ? `<meta name="apple-itunes-app" content="app-id=${escapeHtml(
          iosAppId
        )}, app-argument=${escapeHtml(deepLink)}">`
      : ""
  }

  <style>
    :root {
      /* Matches the iOS app: ozBg ≈ #121A24, orange brand accent */
      --bg: #0E141D;
      --card: #121A24;
      --card-elevated: #17212E;
      --chip: rgba(255, 255, 255, 0.06);
      --text: #F2F5F9;
      --text-secondary: rgba(190, 201, 214, 0.85);
      --text-tertiary: rgba(148, 161, 178, 0.6);
      --accent: #F25A1F;
      --accent-soft: #FF7A3C;
      --border: rgba(255, 255, 255, 0.07);
      --danger: #FF4757;
      --radius: 18px;
      --font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI",
        Roboto, "Helvetica Neue", Arial, sans-serif;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    html { background: var(--bg); }

    body {
      font-family: var(--font);
      background:
        radial-gradient(ellipse 700px 420px at 50% -10%, rgba(242, 90, 31, 0.07), transparent 65%),
        var(--bg);
      color: var(--text);
      min-height: 100vh;
      -webkit-font-smoothing: antialiased;
      overflow-x: hidden;
    }

    .wrap { max-width: 640px; margin: 0 auto; padding: 0 16px; }

    /* ===== STICKY TOP BAR ===== */
    .topBanner {
      position: sticky;
      top: 0;
      z-index: 100;
      background: rgba(14, 20, 29, 0.85);
      backdrop-filter: blur(18px) saturate(1.3);
      -webkit-backdrop-filter: blur(18px) saturate(1.3);
      border-bottom: 1px solid var(--border);
      transition: transform 0.25s ease;
    }
    .topBanner.hidden { transform: translateY(-100%); }
    .topBannerInner {
      max-width: 640px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      height: 60px;
      padding: 0 16px;
    }
    .topLeft { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .appIcon {
      width: 36px; height: 36px;
      border-radius: 9px;
      object-fit: cover;
      flex-shrink: 0;
    }
    .topAppName { font-size: 15px; font-weight: 800; letter-spacing: -0.02em; }
    .topSub { font-size: 11.5px; color: var(--text-tertiary); }
    .topRight { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
    .topClose {
      width: 30px; height: 30px;
      border-radius: 999px;
      border: none;
      background: var(--chip);
      color: var(--text-tertiary);
      cursor: pointer;
      font-size: 13px;
      display: flex; align-items: center; justify-content: center;
    }

    /* ===== BUTTONS ===== */
    .btn {
      appearance: none;
      border: 0;
      font-family: var(--font);
      font-weight: 700;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      white-space: nowrap;
      transition: transform 0.12s ease, box-shadow 0.15s ease, background 0.15s ease;
      letter-spacing: -0.01em;
    }
    .btn:active { transform: scale(0.97); }

    .btn-primary {
      background: linear-gradient(135deg, var(--accent), var(--accent-soft));
      color: #fff;
      border-radius: 999px;
      padding: 9px 18px;
      font-size: 13.5px;
      font-weight: 800;
      box-shadow: 0 4px 18px rgba(242, 90, 31, 0.30);
    }
    .btn-primary:hover { box-shadow: 0 6px 24px rgba(242, 90, 31, 0.42); }

    .btn-ghost {
      background: var(--chip);
      color: var(--text-secondary);
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 9px 16px;
      font-size: 13px;
    }
    .btn-ghost:hover { background: rgba(255,255,255,0.09); color: var(--text); }

    .btn-cta {
      width: 100%;
      background: linear-gradient(135deg, var(--accent), var(--accent-soft));
      color: #fff;
      font-weight: 800;
      border-radius: 999px;
      padding: 16px 28px;
      font-size: 16px;
      letter-spacing: -0.02em;
      box-shadow:
        0 8px 30px rgba(242, 90, 31, 0.35),
        inset 0 1px 0 rgba(255, 255, 255, 0.18);
    }
    .btn-cta:hover { box-shadow: 0 10px 38px rgba(242, 90, 31, 0.48); }

    /* ===== CARD ===== */
    .card {
      margin-top: 16px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
      box-shadow: 0 22px 60px rgba(0, 0, 0, 0.45);
      animation: cardEnter 0.5s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    @keyframes cardEnter {
      from { opacity: 0; transform: translateY(16px); }
      to   { opacity: 1; transform: translateY(0); }
    }

    /* ===== COMMUNITY BAR ===== */
    .communityBar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
    }
    .communityLeft {
      display: flex; align-items: center; gap: 10px; min-width: 0;
      text-decoration: none; color: inherit;
    }
    .cIcon {
      width: 34px; height: 34px;
      border-radius: 999px;
      object-fit: cover;
      background: var(--card-elevated);
      flex-shrink: 0;
    }
    .cName { font-size: 14px; font-weight: 800; letter-spacing: -0.01em; }
    .cSub { font-size: 11.5px; color: var(--text-tertiary); }

    /* ===== HERO ===== */
    .hero {
      position: relative;
      width: 100%;
      aspect-ratio: 16/9;
      background: #000;
      overflow: hidden;
    }
    .hero video, .hero img.heroMedia {
      width: 100%; height: 100%;
      object-fit: cover;
      display: block;
    }
    .hero.sensitive video,
    .hero.sensitive img.heroMedia {
      filter: blur(34px) brightness(0.55);
      transform: scale(1.1);
    }
    .hero.revealed video,
    .hero.revealed img.heroMedia {
      filter: none;
      transform: none;
    }
    .sensitiveOverlay {
      position: absolute;
      inset: 0;
      z-index: 3;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      background: rgba(0, 0, 0, 0.25);
    }
    .hero.revealed .sensitiveOverlay { display: none; }
    .sensitiveLabel {
      font-size: 14px;
      font-weight: 800;
      letter-spacing: 0.02em;
      color: #fff;
      text-shadow: 0 2px 10px rgba(0,0,0,0.6);
    }
    .revealBtn {
      background: #fff;
      color: #000;
      border: none;
      border-radius: 999px;
      padding: 11px 26px;
      font-size: 14.5px;
      font-weight: 800;
      font-family: var(--font);
      cursor: pointer;
    }
    .hero-badge {
      position: absolute;
      bottom: 12px; left: 12px;
      z-index: 2;
      font-size: 10.5px;
      font-weight: 800;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      padding: 5px 10px;
      border-radius: 999px;
      background: rgba(0, 0, 0, 0.6);
      backdrop-filter: blur(8px);
      color: rgba(255, 255, 255, 0.9);
    }

    /* ===== VIDEO PLAYER (custom, app-style) ===== */
    .ozPlayer { user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; }
    .ozPlayer video { position: relative; z-index: 1; object-fit: contain; background: transparent; }
    .vBackdrop {
      position: absolute; inset: -40px; z-index: 0;
      background: center/cover no-repeat; filter: blur(36px) brightness(0.45) saturate(1.2);
    }
    .vTap { position: absolute; inset: 0; z-index: 2; cursor: pointer; }
    .vScrim {
      position: absolute; left: 0; right: 0; bottom: 0; height: 45%; z-index: 2; pointer-events: none;
      background: linear-gradient(180deg, transparent, rgba(0,0,0,0.65));
      opacity: 0; transition: opacity .25s ease;
    }
    .ozPlayer svg { display: block; }
    .vBigPlay {
      position: absolute; left: 50%; top: 50%; z-index: 4;
      width: 68px; height: 68px; margin: -34px 0 0 -34px; border-radius: 999px;
      border: 1px solid rgba(255,255,255,0.22); cursor: pointer;
      background: rgba(10,14,20,0.45); backdrop-filter: blur(14px) saturate(1.4); -webkit-backdrop-filter: blur(14px) saturate(1.4);
      color: #fff; display: flex; align-items: center; justify-content: center;
      box-shadow: 0 10px 30px rgba(0,0,0,0.35);
      transition: transform .18s ease, opacity .2s ease;
    }
    .vBigPlay:active { transform: scale(0.94); }
    .vBigPlay svg { width: 26px; height: 26px; margin-left: 3px; }
    .vFlash {
      position: absolute; left: 50%; top: 50%; z-index: 4; pointer-events: none;
      width: 60px; height: 60px; margin: -30px 0 0 -30px; border-radius: 999px;
      background: rgba(0,0,0,0.45); color: #fff; display: flex; align-items: center; justify-content: center;
      opacity: 0; transform: scale(0.8);
    }
    .vFlash svg { width: 24px; height: 24px; }
    .vFlash.go { animation: vFlash .55s ease forwards; }
    @keyframes vFlash { 0% { opacity: 0; transform: scale(.8); } 25% { opacity: 1; transform: scale(1); } 100% { opacity: 0; transform: scale(1.15); } }
    .vSpinner {
      position: absolute; left: 50%; top: 50%; z-index: 3; width: 34px; height: 34px; margin: -17px 0 0 -17px;
      border-radius: 999px; border: 3px solid rgba(255,255,255,0.25); border-top-color: #fff;
      animation: vSpin .8s linear infinite; display: none; pointer-events: none;
    }
    @keyframes vSpin { to { transform: rotate(360deg); } }
    .vBar {
      position: absolute; left: 0; right: 0; bottom: 0; z-index: 5;
      display: flex; align-items: center; gap: 4px; padding: 0 8px 6px;
      opacity: 0; transform: translateY(6px); pointer-events: none;
      transition: opacity .22s ease, transform .22s ease;
    }
    .vBtn {
      appearance: none; border: 0; background: transparent; color: #fff; cursor: pointer;
      width: 36px; height: 36px; border-radius: 999px; display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .vBtn:active { background: rgba(255,255,255,0.12); }
    .vBtn svg { width: 18px; height: 18px; }
    .vTrack { position: relative; flex: 1; height: 36px; cursor: pointer; touch-action: none; }
    .vTrack .rail, .vTrack .buf, .vTrack .fill {
      position: absolute; left: 0; top: 50%; height: 4px; margin-top: -2px; border-radius: 999px;
    }
    .vTrack .rail { right: 0; background: rgba(255,255,255,0.22); }
    .vTrack .buf { width: 0; background: rgba(255,255,255,0.32); }
    .vTrack .fill { width: 0; background: linear-gradient(90deg, var(--accent), var(--accent-soft)); }
    .vTrack .knob {
      position: absolute; top: 50%; left: 0; width: 13px; height: 13px; margin: -6.5px 0 0 -6.5px; border-radius: 999px;
      background: #fff; box-shadow: 0 1px 6px rgba(0,0,0,0.4); transition: transform .12s ease;
    }
    .ozPlayer.scrubbing .vTrack .knob { transform: scale(1.35); }
    .vTime {
      font-size: 12px; font-weight: 700; color: #fff; font-variant-numeric: tabular-nums;
      min-width: 42px; text-align: right; padding-right: 2px; text-shadow: 0 1px 4px rgba(0,0,0,0.5);
    }
    .vMini {
      position: absolute; left: 0; right: 0; bottom: 0; height: 3px; z-index: 4; pointer-events: none;
      background: rgba(255,255,255,0.15); opacity: 0; transition: opacity .2s ease;
    }
    .vMini i { display: block; height: 100%; width: 0; background: linear-gradient(90deg, var(--accent), var(--accent-soft)); }
    .vMute {
      position: absolute; right: 10px; bottom: 12px; z-index: 5;
      appearance: none; border: 0; cursor: pointer; color: #fff;
      width: 32px; height: 32px; border-radius: 999px; display: flex; align-items: center; justify-content: center;
      background: rgba(0,0,0,0.6); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      opacity: 0; pointer-events: none; transition: opacity .2s ease;
    }
    .vMute svg { width: 15px; height: 15px; }
    .vEnd {
      position: absolute; inset: 0; z-index: 6; display: none; align-items: center; justify-content: center; gap: 34px;
      background: rgba(0,0,0,0.5);
    }
    .vEndBtn {
      appearance: none; border: 0; background: transparent; color: #fff; cursor: pointer; text-decoration: none;
      display: flex; flex-direction: column; align-items: center; gap: 9px;
      font-family: var(--font); font-size: 11.5px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase;
    }
    .vEndBtn .ring {
      width: 56px; height: 56px; border-radius: 999px; border: 2px solid #fff; display: flex; align-items: center; justify-content: center;
    }
    .vEndBtn.accent .ring { border-color: transparent; background: linear-gradient(135deg, var(--accent), var(--accent-soft)); }
    .vEndBtn svg { width: 22px; height: 22px; }
    .vError {
      position: absolute; inset: 0; z-index: 6; display: none; flex-direction: column; align-items: center; justify-content: center;
      gap: 6px; text-align: center; padding: 20px; background: rgba(0,0,0,0.6); color: #fff; font-size: 14px; font-weight: 700;
    }
    .vError span { font-size: 12.5px; font-weight: 500; color: rgba(255,255,255,0.7); }

    /* states */
    .ozPlayer.started .vBigPlay { opacity: 0; pointer-events: none; transform: scale(0.85); }
    .ozPlayer.loading .vSpinner { display: block; }
    .ozPlayer.started.ui .vBar { opacity: 1; transform: none; pointer-events: auto; }
    .ozPlayer.started.ui .vScrim { opacity: 1; }
    .ozPlayer.started:not(.ui) .vMini { opacity: 1; }
    .ozPlayer.started:not(.ui).playing .vMute { opacity: 1; pointer-events: auto; }
    .ozPlayer.ended .vEnd { display: flex; }
    .ozPlayer.ended .vBar, .ozPlayer.ended .vMini, .ozPlayer.ended .vMute, .ozPlayer.ended .vScrim { opacity: 0 !important; pointer-events: none !important; }
    .ozPlayer.failed .vError { display: flex; }
    .ozPlayer .i-pause, .ozPlayer.playing .i-play, .ozPlayer .i-muted, .ozPlayer.muted .i-sound,
    .ozPlayer .i-shrink, .ozPlayer.expanded .i-grow { display: none; }
    .ozPlayer.playing .i-pause, .ozPlayer.muted .i-muted, .ozPlayer.expanded .i-shrink { display: block; }
    .hero.sensitive:not(.revealed) .vBigPlay, .hero.sensitive:not(.revealed) .vTap { display: none; }

    /* Own fullscreen (iPhone has no element fullscreen) */
    .ozPlayer.expanded {
      position: fixed; inset: 0; z-index: 1000; aspect-ratio: auto; width: 100vw; height: 100vh; height: 100dvh;
      background: #000; padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
    }
    .ozPlayer.expanded .vBackdrop { display: none; }
    .ozPlayer.expanded .vBar { padding-bottom: calc(env(safe-area-inset-bottom) + 10px); }
    .ozPlayer:fullscreen { aspect-ratio: auto; }
    body.vLocked { overflow: hidden; }

    /* ===== PHOTO + LIGHTBOX ===== */
    .ozPhoto { cursor: zoom-in; -webkit-tap-highlight-color: transparent; }
    .gTrack {
      position: absolute; inset: 0; z-index: 1; display: flex; overflow-x: auto; overflow-y: hidden;
      scroll-snap-type: x mandatory; scrollbar-width: none; -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain;
    }
    .gTrack::-webkit-scrollbar { display: none; }
    .gSlide { flex: 0 0 100%; height: 100%; scroll-snap-align: center; scroll-snap-stop: always; }
    .ozPhoto .gSlide img.heroMedia { width: 100%; height: 100%; object-fit: contain; display: block; }
    .hero.sensitive:not(.revealed) .gTrack { overflow: hidden; }
    .hero.sensitive .gSlide img.heroMedia { filter: blur(34px) brightness(0.55); transform: scale(1.1); }
    .hero.sensitive.revealed .gSlide img.heroMedia { filter: none; transform: none; }
    .gCount {
      position: absolute; top: 10px; right: 10px; z-index: 2; padding: 4px 10px; border-radius: 999px;
      font-size: 12px; font-weight: 800; color: #fff; font-variant-numeric: tabular-nums;
      background: rgba(0,0,0,0.55); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
    }
    .gDots { position: absolute; left: 0; right: 0; bottom: 12px; z-index: 2; display: flex; justify-content: center; gap: 6px; pointer-events: none; }
    .gDots i { width: 6px; height: 6px; border-radius: 999px; background: rgba(255,255,255,0.45); transition: all .2s ease; }
    .gDots i.on { width: 16px; background: #fff; }
    .gNav {
      position: absolute; top: 50%; z-index: 2; width: 36px; height: 36px; margin-top: -18px; border-radius: 999px;
      appearance: none; border: 1px solid rgba(255,255,255,0.18); cursor: pointer; color: #fff;
      background: rgba(0,0,0,0.5); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      display: none; align-items: center; justify-content: center; transition: opacity .2s ease;
    }
    .gNav svg { width: 16px; height: 16px; display: block; }
    .gPrev { left: 12px; } .gNext { right: 12px; }
    .gNav[disabled] { opacity: 0; pointer-events: none; }
    @media (hover: hover) { .ozGallery .gNav { display: flex; } }
    .hero.sensitive:not(.revealed) .gNav, .hero.sensitive:not(.revealed) .gDots, .hero.sensitive:not(.revealed) .gCount { display: none; }
    .pZoom {
      position: absolute; right: 10px; bottom: 10px; z-index: 2; width: 32px; height: 32px; border-radius: 999px;
      display: flex; align-items: center; justify-content: center; color: #fff;
      background: rgba(0,0,0,0.55); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      border: 1px solid rgba(255,255,255,0.16);
    }
    .pZoom svg { width: 15px; height: 15px; display: block; }
    .hero.sensitive:not(.revealed) .pZoom { display: none; }
    .hero.sensitive:not(.revealed).ozPhoto { cursor: default; }
    .lb {
      position: fixed; inset: 0; z-index: 2000; background: #000;
      display: flex; align-items: center; justify-content: center;
      opacity: 0; transition: opacity .22s ease; -webkit-tap-highlight-color: transparent;
    }
    .lb.open { opacity: 1; }
    .lbTrack {
      position: absolute; inset: 0; display: flex; overflow-x: auto; overflow-y: hidden; scroll-snap-type: x mandatory;
      scrollbar-width: none; overscroll-behavior: contain;
    }
    .lbTrack::-webkit-scrollbar { display: none; }
    .lb.zoomed .lbTrack { overflow: hidden; }
    .lbScroll { flex: 0 0 100%; height: 100%; overflow: auto; -webkit-overflow-scrolling: touch; display: flex; scroll-snap-align: center; scroll-snap-stop: always; }
    .lbCount {
      position: absolute; top: calc(env(safe-area-inset-top) + 20px); left: 0; right: 0; z-index: 1; text-align: center;
      font-size: 13px; font-weight: 800; color: rgba(255,255,255,0.85); pointer-events: none; font-variant-numeric: tabular-nums;
    }
    .lbScroll img {
      margin: auto; max-width: 100%; max-height: 100%; object-fit: contain; display: block;
      transform: scale(.96); transition: transform .25s cubic-bezier(.16,1,.3,1); cursor: zoom-in;
    }
    .lb.open .lbScroll img { transform: none; }
    .lbScroll.zoomed img { max-width: none; max-height: none; width: 250%; cursor: zoom-out; }
    .lbClose {
      position: absolute; top: calc(env(safe-area-inset-top) + 12px); left: 12px; z-index: 2;
      appearance: none; border: 0; width: 40px; height: 40px; border-radius: 999px; cursor: pointer; color: #fff;
      background: rgba(255,255,255,0.14); backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
      display: flex; align-items: center; justify-content: center;
    }
    .lbClose svg { width: 16px; height: 16px; display: block; }
    .lbHint {
      position: absolute; left: 0; right: 0; bottom: calc(env(safe-area-inset-bottom) + 18px); z-index: 2;
      text-align: center; font-size: 12px; font-weight: 600; color: rgba(255,255,255,0.55); pointer-events: none;
    }

    /* ===== META ===== */
    .meta { padding: 16px; }

    .authorRow {
      display: flex; align-items: center; gap: 10px;
      margin-bottom: 12px;
    }
    .uAvatar {
      width: 34px; height: 34px;
      border-radius: 999px;
      object-fit: cover;
      background: var(--card-elevated);
      flex-shrink: 0;
    }
    .authorName { font-size: 13.5px; font-weight: 700; }
    .authorMeta {
      font-size: 12px;
      color: var(--text-tertiary);
      display: flex; align-items: center; gap: 5px;
    }

    .postTitle {
      font-size: 24px;
      line-height: 1.2;
      font-weight: 800;
      letter-spacing: -0.02em;
      margin-bottom: 8px;
    }
    .postBody .rt { color: var(--accent-soft); font-weight: 700; text-decoration: none; }
    .postBody .rt:hover { text-decoration: underline; }
    .postBody {
      color: var(--text-secondary);
      font-size: 14.5px;
      line-height: 1.55;
      white-space: pre-wrap;
    }

    .tags { margin-top: 12px; display: flex; gap: 6px; flex-wrap: wrap; }
    .pill {
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      padding: 5px 11px;
      border-radius: 999px;
      background: var(--chip);
      border: 1px solid var(--border);
      color: var(--text-secondary);
    }
    .pill.danger {
      background: rgba(255, 71, 87, 0.10);
      border-color: rgba(255, 71, 87, 0.22);
      color: rgba(255, 99, 112, 0.95);
    }

    /* ===== CTA ===== */
    .ctaSection {
      border-top: 1px solid var(--border);
      padding: 24px 16px 22px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
      background: linear-gradient(180deg, rgba(242, 90, 31, 0.05), transparent 70%);
    }
    .ctaHeadline {
      font-size: 15px;
      font-weight: 700;
      text-align: center;
      letter-spacing: -0.01em;
    }
    .ctaHeadline strong { color: var(--accent-soft); font-weight: 800; }
    .ctaSub {
      font-size: 12px;
      color: var(--text-tertiary);
      text-align: center;
      margin-top: -6px;
    }
    .ctaStore {
      font-size: 13px;
      color: var(--text-tertiary);
      text-decoration: none;
      padding: 6px 10px;
    }
    .ctaStore:hover { color: var(--text-secondary); }

    /* ===== FOOTER ===== */
    .footer {
      margin-top: 24px;
      padding-bottom: 110px; /* room for floating bar */
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }
    .footerLogo {
      width: 30px; height: 30px;
      border-radius: 8px;
    }
    .footerBrand {
      font-size: 12px;
      font-weight: 700;
      color: var(--text-tertiary);
      letter-spacing: 0.02em;
    }

    /* ===== FLOATING BOTTOM BAR (MOBILE) ===== */
    .floatingBar {
      position: fixed;
      bottom: 0;
      left: 0; right: 0;
      z-index: 90;
      padding: 12px 16px calc(env(safe-area-inset-bottom, 8px) + 12px);
      background: rgba(14, 20, 29, 0.9);
      backdrop-filter: blur(18px) saturate(1.3);
      -webkit-backdrop-filter: blur(18px) saturate(1.3);
      border-top: 1px solid var(--border);
      transform: translateY(110%); opacity: 0; pointer-events: none;
      transition: transform .35s cubic-bezier(0.16, 1, 0.3, 1), opacity .25s ease;
    }
    .floatingBar.show { transform: none; opacity: 1; pointer-events: auto; }
    @keyframes floatUp {
      from { opacity: 0; transform: translateY(100%); }
      to   { opacity: 1; transform: translateY(0); }
    }
    .floatingBarInner {
      max-width: 640px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .floatingBarText { flex: 1; min-width: 0; }
    .floatingBarText p:first-child { font-size: 13px; font-weight: 800; }
    .floatingBarText p:last-child { font-size: 11.5px; color: var(--text-tertiary); }

    @media (max-width: 520px) {
      .postTitle { font-size: 21px; }
    }
    @media (min-width: 768px) {
      .floatingBar { display: none; }
      .footer { padding-bottom: 40px; }
    }
    /* ===== DESKTOP (Reddit-style: post left, community sidebar right) ===== */
    .pSide { display: none; }
    @media (min-width: 1024px) {
      .wrap, .topBannerInner { max-width: 1120px; padding-left: 24px; padding-right: 24px; }
      .postLayout { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 24px; align-items: start; }
      .hero { aspect-ratio: auto; height: min(68vh, 620px); }
      .ozPlayer.expanded { height: 100vh; }
      .postTitle { font-size: 28px; }
      .postBody { font-size: 15.5px; }
      .pSide { display: flex; flex-direction: column; gap: 16px; position: sticky; top: 92px; margin-top: 16px; }
      .pSideCard, .pPromo {
        background: var(--card); border: 1px solid var(--border); border-radius: 20px; overflow: hidden;
        box-shadow: 0 18px 50px rgba(0,0,0,0.35);
      }
      .pSideBanner {
        height: 72px; background-color: #0C1628; background-size: cover; background-position: center;
        background-image: radial-gradient(ellipse 60% 120% at 15% 0%, rgba(36,89,245,.55), transparent 70%),
          linear-gradient(135deg, #0F1D3A, #0A111D);
      }
      .pSideBody { padding: 0 20px 20px; }
      .pSide a { color: inherit; }
      .pSideComm { display: block; text-decoration: none; }
      .pSideComm > div { margin-top: 8px; }
      .pSideComm img {
        display: block; margin-top: -28px; width: 56px; height: 56px; border-radius: 16px; object-fit: cover; border: 3px solid var(--card); background: var(--card-elevated);
      }
      .pSideHandle { font-size: 16px; font-weight: 800; letter-spacing: -0.01em; }
      .pSideName { font-size: 12.5px; color: var(--text-tertiary); margin-top: 1px; }
      .pSideAbout { margin-top: 14px; font-size: 13.5px; line-height: 1.55; color: var(--text-secondary); }
      .pSideStats {
        display: flex; margin-top: 16px; border: 1px solid var(--border); border-radius: 14px; overflow: hidden;
        background: rgba(255,255,255,0.025);
      }
      .pSideStats div { flex: 1; padding: 11px 8px; text-align: center; display: flex; flex-direction: column; gap: 2px; }
      .pSideStats div + div { border-left: 1px solid var(--border); }
      .pSideStats b { font-size: 15px; font-weight: 800; }
      .pSideStats span { font-size: 11.5px; color: var(--text-tertiary); }
      .pSideBtn {
        margin-top: 16px; display: flex; justify-content: center; padding: 11px; border-radius: 999px; text-decoration: none;
        font-size: 14px; font-weight: 800; background: rgba(255,255,255,0.07); border: 1px solid var(--border);
        transition: background .15s ease;
      }
      .pSideBtn:hover { background: rgba(255,255,255,0.11); }
      .pPromo {
        display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 20px;
        background: radial-gradient(ellipse 120% 90% at 0% 0%, rgba(36,89,245,0.22), transparent 60%), var(--card);
      }
      .pPromoLogo { width: 48px; height: 48px; border-radius: 12px; box-shadow: 0 8px 24px rgba(36,89,245,0.4); margin-bottom: 4px; }
      .pPromoTitle { font-size: 16px; font-weight: 800; letter-spacing: -0.01em; }
      .pPromoText { font-size: 13px; line-height: 1.5; color: var(--text-secondary); }
      .pPromoSoon {
        margin-top: 4px; font-size: 12px; font-weight: 700; color: var(--text-tertiary); padding: 7px 12px; border-radius: 999px;
        background: rgba(255,255,255,0.06); border: 1px solid var(--border);
      }
    }
  </style>
</head>

<body>
  <!-- ===== STICKY TOP BANNER ===== -->
  <div class="topBanner" id="topBanner">
    <div class="topBannerInner">
      <div class="topLeft">
        <img class="appIcon" src="${escapeHtml(appIconUrl)}" alt="${escapeHtml(appName)}"
             onerror="this.onerror=null;this.src='${planeFallback}'" />
        <div>
          <div class="topAppName">${escapeHtml(appName)}</div>
          <div class="topSub">The Aviation Community</div>
        </div>
      </div>
      <div class="topRight">
        <a class="btn btn-primary" href="#" id="topOpenBtn">Open app</a>
        <button class="topClose" id="bannerClose" aria-label="Close banner">✕</button>
      </div>
    </div>
  </div>

  <!-- ===== MAIN CARD ===== -->
  <div class="wrap">
    <div class="postLayout">
    <div class="card">

      <!-- Community Bar -->
      <div class="communityBar">
        <a class="communityLeft" href="${escapeHtml(communityUrl)}" rel="noopener">
          <img class="cIcon" src="${escapeHtml(communityIcon || planeFallback)}" alt="${escapeHtml(communityHandle)}"
               onerror="this.onerror=null;this.src='${planeFallback}'" />
          <div>
            <div class="cName">${escapeHtml(communityHandle)}</div>
            <div class="cSub">${escapeHtml(communityName)}</div>
          </div>
        </a>
      </div>

      <!-- Hero Media -->
      ${heroHtml}

      <!-- Post Content -->
      <div class="meta">
        <div class="authorRow">
          <img class="uAvatar" src="${escapeHtml(userAvatar || personFallback)}" alt="${escapeHtml(username)}"
               onerror="this.onerror=null;this.src='${personFallback}'" />
          <div>
            <div class="authorName">${escapeHtml(username)}</div>
            <div class="authorMeta">
              <span>${escapeHtml(communityHandle)}</span>
              ${timeAgoText ? `<span>·</span><span>${escapeHtml(timeAgoText)}</span>` : ""}
            </div>
          </div>
        </div>

        <h1 class="postTitle">${escapeHtml(title)}</h1>
        ${post.body ? `<p class="postBody">${linkify(escapeHtml(stripAndTrim(String(post.body), 400)))}</p>` : ""}

        ${
          isNsfw || isSpoiler || post.link_url
            ? `<div class="tags">
                ${isNsfw ? `<span class="pill danger">NSFW</span>` : ""}
                ${isSpoiler ? `<span class="pill danger">Spoiler</span>` : ""}
                ${post.link_url ? `<span class="pill">Link</span>` : ""}
              </div>`
            : ""
        }
      </div>

      <!-- CTA -->
      <div class="ctaSection">
        <div class="ctaHeadline">See the full post in <strong>${escapeHtml(appName)}</strong></div>
        <div class="ctaSub">Comments · Votes · Live streams · The aviation community</div>
        <a class="btn btn-cta" href="#" id="mainOpenBtn">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>
          Open in ${escapeHtml(appName)}
        </a>
        ${
          storeUrl
            ? `<a class="ctaStore" href="${escapeHtml(storeUrl)}" rel="noopener">Don't have the app? Download it free →</a>`
            : `<div class="ctaStore" id="comingSoon">Coming soon to the App Store</div>`
        }
      </div>

    </div>

    <!-- Desktop sidebar -->
    <aside class="pSide">
      ${community ? `
      <div class="pSideCard">
        <div class="pSideBanner" ${communityBanner ? `style="background-image:url('${escapeHtml(communityBanner)}')"` : ""}></div>
        <div class="pSideBody">
          <a class="pSideComm" href="${escapeHtml(communityUrl)}">
            <img src="${escapeHtml(communityIcon || planeFallback)}" alt="" onerror="this.onerror=null;this.src='${planeFallback}'" />
            <div><div class="pSideHandle">${escapeHtml(communityHandle)}</div><div class="pSideName">${escapeHtml(communityName)}</div></div>
          </a>
          ${communityAbout ? `<p class="pSideAbout">${escapeHtml(stripAndTrim(communityAbout, 220))}</p>` : ""}
          <div class="pSideStats">
            <div><b>${escapeHtml(fmtCount(communityMembers))}</b><span>${communityMembers === 1 ? "Member" : "Members"}</span></div>
            ${communityCreated ? `<div><b>${escapeHtml(communityCreated)}</b><span>Created</span></div>` : ""}
          </div>
          <a class="pSideBtn" href="${escapeHtml(communityUrl)}">View community</a>
        </div>
      </div>` : ""}
      <div class="pPromo">
        <img class="pPromoLogo" src="${escapeHtml(appIconUrl)}" alt="" onerror="this.onerror=null;this.src='${planeFallback}'" />
        <div class="pPromoTitle">Ozvion for iPhone</div>
        <p class="pPromoText">Spottings, airline communities and live streams from the runway — all in one app.</p>
        ${storeUrl
          ? `<a class="btn btn-primary" href="${escapeHtml(storeUrl)}" rel="noopener">Download on the App Store</a>`
          : `<div class="pPromoSoon">Coming soon to the App Store</div>`}
      </div>
    </aside>
    </div>

    <!-- Footer -->
    <div class="footer">
      <img class="footerLogo" src="${escapeHtml(appIconUrl)}" alt=""
           onerror="this.onerror=null;this.src='${planeFallback}'" />
      <div class="footerBrand">${escapeHtml(appName)} — The Aviation Community</div>
    </div>
  </div>

  <!-- ===== FLOATING BOTTOM BAR (MOBILE) ===== -->
  <div class="floatingBar" id="floatingBar">
    <div class="floatingBarInner">
      <img class="appIcon" src="${escapeHtml(appIconUrl)}" alt=""
           style="width:34px;height:34px;border-radius:8px;"
           onerror="this.onerror=null;this.src='${planeFallback}'" />
      <div class="floatingBarText">
        <p>Open in ${escapeHtml(appName)}</p>
        <p>Full post, comments &amp; more</p>
      </div>
      <a class="btn btn-primary" href="#" id="floatOpenBtn" style="padding:10px 18px;font-size:13px;">Open</a>
    </div>
  </div>

  <script>
    (function(){
      var DEEP_LINK = ${JSON.stringify(deepLink)};
      var STORE_URL = ${JSON.stringify(storeUrl)};

      // --- Banner close (persist per session) ---
      var banner = document.getElementById('topBanner');
      var closeBtn = document.getElementById('bannerClose');
      if (banner && closeBtn) {
        try {
          if (sessionStorage.getItem('ozvion_banner_closed') === '1') {
            banner.classList.add('hidden');
          }
          closeBtn.addEventListener('click', function(){
            banner.classList.add('hidden');
            sessionStorage.setItem('ozvion_banner_closed', '1');
          });
        } catch(e) {}
      }

      // --- Smart open: try the app, fall back to the store ---
      // Only on user tap (no auto-redirect on load: that shows an ugly
      // "address invalid" alert on iOS for users without the app).
      function smartOpen(e) {
        e.preventDefault();
        var fellBack = false;
        var onHide = function() { fellBack = true; };
        document.addEventListener('visibilitychange', onHide, { once: true });

        window.location.href = DEEP_LINK;

        setTimeout(function() {
          document.removeEventListener('visibilitychange', onHide);
          // Still visible after 1.4s → app not installed → go to store
          if (!fellBack && !document.hidden) {
            if (STORE_URL) {
              window.location.href = STORE_URL;
            } else {
              // No App Store link yet: point people to the notice instead of doing nothing.
              var cs = document.getElementById('comingSoon');
              if (cs) {
                cs.scrollIntoView({ behavior: 'smooth', block: 'center' });
                cs.style.transition = 'color .3s';
                cs.style.color = '#FF7A3C';
              }
            }
          }
        }, 1400);
      }

      ['topOpenBtn', 'mainOpenBtn', 'floatOpenBtn', 'endOpenBtn'].forEach(function(btnId){
        var el = document.getElementById(btnId);
        if (el) el.addEventListener('click', smartOpen);
      });

      // --- Floating bar: only once the main button has scrolled out of view ---
      var fbar = document.getElementById('floatingBar');
      var mainCta = document.getElementById('mainOpenBtn');
      if (fbar && mainCta && 'IntersectionObserver' in window) {
        new IntersectionObserver(function(entries){
          var en = entries[0];
          fbar.classList.toggle('show', !en.isIntersecting && en.boundingClientRect.top < 0);
        }).observe(mainCta);
      } else if (fbar) { fbar.classList.add('show'); }

      // --- NSFW / spoiler reveal ---
      var revealBtn = document.getElementById('revealBtn');
      var heroEl = document.getElementById('heroEl');
      if (revealBtn && heroEl) {
        revealBtn.addEventListener('click', function(){
          heroEl.classList.add('revealed');
        });
      }
    })();
  </script>
  <script>
    (function(){
      var box = document.getElementById('heroEl');
      if (!box || !box.classList.contains('ozPlayer')) return;
      var v = box.querySelector('video');
      var q = function(sel){ return box.querySelector(sel); };
      var track = q('.vTrack'), fill = q('.vTrack .fill'), buf = q('.vTrack .buf'), knob = q('.vTrack .knob');
      var mini = q('.vMini i'), time = q('.vTime'), flash = q('.vFlash');
      var sensitive = box.getAttribute('data-sensitive') === '1';
      var hideTimer = null, userPaused = false, scrubbing = false;

      var PLAY = q('[data-v="toggle"] .i-play').outerHTML, PAUSE = q('[data-v="toggle"] .i-pause').outerHTML;
      function cls(name, on){ box.classList.toggle(name, !!on); }
      function fmt(t){ t = Math.max(0, Math.floor(t || 0)); return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2); }
      function showUI(){
        cls('ui', true);
        clearTimeout(hideTimer);
        if (!v.paused) hideTimer = setTimeout(function(){ if (!scrubbing) cls('ui', false); }, 2600);
      }
      function pulse(svg){
        flash.innerHTML = svg; flash.querySelector('svg').style.display = 'block';
        flash.classList.remove('go'); void flash.offsetWidth; flash.classList.add('go');
      }
      function play(withSound){
        if (withSound) v.muted = false;
        cls('started', true); cls('ended', false);
        var p = v.play();
        if (p && p.catch) p.catch(function(){ v.muted = true; cls('muted', true); v.play().catch(function(){}); });
      }
      function toggle(){
        if (v.paused || v.ended) { userPaused = false; play(false); pulse(PLAY); }
        else { userPaused = true; v.pause(); pulse(PAUSE); }
        showUI();
      }
      function paint(){
        var d = v.duration || 0, t = v.currentTime || 0, r = d ? t / d : 0;
        fill.style.width = (r * 100) + '%'; knob.style.left = (r * 100) + '%'; mini.style.width = (r * 100) + '%';
        time.textContent = d ? '-' + fmt(d - t) : fmt(t);
        try { if (v.buffered.length && d) buf.style.width = (v.buffered.end(v.buffered.length - 1) / d * 100) + '%'; } catch (_) {}
      }

      cls('muted', v.muted);
      var quietStart = false;
      v.addEventListener('play', function(){ cls('playing', true); if (quietStart) { quietStart = false; cls('ui', false); } else showUI(); });
      v.addEventListener('pause', function(){ cls('playing', false); cls('ui', true); clearTimeout(hideTimer); });
      v.addEventListener('waiting', function(){ cls('loading', true); });
      v.addEventListener('playing', function(){ cls('loading', false); });
      v.addEventListener('canplay', function(){ cls('loading', false); });
      v.addEventListener('timeupdate', paint);
      v.addEventListener('progress', paint);
      v.addEventListener('loadedmetadata', paint);
      v.addEventListener('volumechange', function(){ cls('muted', v.muted); });
      v.addEventListener('ended', function(){ cls('playing', false); cls('ended', true); });
      v.addEventListener('error', function(){ cls('loading', false); cls('failed', true); });

      q('.vBigPlay').addEventListener('click', function(e){ e.stopPropagation(); userPaused = false; play(true); });
      q('.vTap').addEventListener('click', function(){
        if (!box.classList.contains('started')) { userPaused = false; play(true); return; }
        // Autoplaying without sound: the first tap turns the sound on (like the app).
        if (!v.paused && v.muted && !box.classList.contains('touched')) { cls('touched', true); v.muted = false; showUI(); return; }
        cls('touched', true);
        // Touch: first tap shows the controls, second tap plays/pauses.
        if (window.matchMedia('(hover: none)').matches && !box.classList.contains('ui') && !v.paused) { showUI(); return; }
        toggle();
      });
      box.addEventListener('mousemove', function(){ if (box.classList.contains('started')) showUI(); });
      q('[data-v="toggle"]').addEventListener('click', function(e){ e.stopPropagation(); toggle(); });
      function toggleMute(e){ e.stopPropagation(); v.muted = !v.muted; if (!v.muted && v.paused) play(false); showUI(); }
      q('[data-v="mute"]').addEventListener('click', toggleMute);
      q('.vMute').addEventListener('click', toggleMute);
      q('[data-v="replay"]').addEventListener('click', function(e){ e.stopPropagation(); v.currentTime = 0; userPaused = false; play(false); });

      // Seek by tapping or dragging the bar
      function seekTo(clientX){
        var r = track.getBoundingClientRect(), d = v.duration || 0;
        if (!d) return;
        var x = Math.min(Math.max(0, clientX - r.left), r.width);
        v.currentTime = x / r.width * d; paint();
      }
      track.addEventListener('pointerdown', function(e){
        e.stopPropagation(); scrubbing = true; cls('scrubbing', true);
        try { track.setPointerCapture(e.pointerId); } catch (_) {}
        seekTo(e.clientX); showUI();
      });
      track.addEventListener('pointermove', function(e){ if (scrubbing) seekTo(e.clientX); });
      function endScrub(){ if (!scrubbing) return; scrubbing = false; cls('scrubbing', false); showUI(); }
      track.addEventListener('pointerup', endScrub);
      track.addEventListener('pointercancel', endScrub);
      track.addEventListener('click', function(e){ e.stopPropagation(); });

      // Full screen: real fullscreen where the browser allows it, otherwise our own.
      // The card has a transform, which traps position:fixed inside it on iOS.
      // So for our own full screen the player moves to <body> and comes back after.
      var holder = null;
      function setExpanded(on){
        var wasPlaying = !v.paused;
        if (on && !holder) {
          holder = document.createElement('div');
          holder.className = box.className.replace(/\b(expanded|ui|playing|loading)\b/g, '');
          holder.style.aspectRatio = '16 / 9'; holder.style.background = '#000';
          box.parentNode.insertBefore(holder, box);
          document.body.appendChild(box);
        } else if (!on && holder) {
          holder.parentNode.replaceChild(box, holder);
          holder = null;
        }
        cls('expanded', on); document.body.classList.toggle('vLocked', on);
        if (wasPlaying && v.paused) v.play().catch(function(){});
        showUI();
      }
      q('[data-v="expand"]').addEventListener('click', function(e){
        e.stopPropagation();
        var fsEl = document.fullscreenElement || document.webkitFullscreenElement;
        if (fsEl) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
        if (box.classList.contains('expanded')) { setExpanded(false); return; }
        var req = box.requestFullscreen || box.webkitRequestFullscreen;
        if (req && !/iPhone|iPod/.test(navigator.userAgent)) {
          try { var r = req.call(box); if (r && r.catch) r.catch(function(){ setExpanded(true); }); return; } catch (_) {}
        }
        setExpanded(true);
      });
      function onFs(){ cls('expanded', !!(document.fullscreenElement || document.webkitFullscreenElement)); }
      document.addEventListener('fullscreenchange', onFs);
      document.addEventListener('webkitfullscreenchange', onFs);
      document.addEventListener('keydown', function(e){
        if (e.key === 'Escape' && box.classList.contains('expanded')) setExpanded(false);
        if (e.key === ' ' && e.target === document.body && box.classList.contains('started')) { e.preventDefault(); toggle(); }
      });

      // Autoplay muted when in view, like the feed in the app (not for NSFW/spoilers).
      if (!sensitive && 'IntersectionObserver' in window) {
        new IntersectionObserver(function(entries){
          var vis = entries[0].intersectionRatio >= 0.6;
          if (vis && v.paused && !userPaused && !box.classList.contains('ended') && !box.classList.contains('failed')) {
            v.muted = true; quietStart = true; play(false);
          } else if (!vis && !v.paused && !box.classList.contains('expanded')) {
            v.pause();
          }
        }, { threshold: [0, 0.6] }).observe(box);
      }
      var reveal = document.getElementById('revealBtn');
      if (reveal) reveal.addEventListener('click', function(){ userPaused = false; play(true); });
    })();
  </script>
  <script>
    (function(){
      var box = document.getElementById('heroEl');
      if (!box || !box.classList.contains('ozPhoto')) return;
      var track = box.querySelector('.gTrack');
      var srcs = Array.prototype.map.call(box.querySelectorAll('.gSlide img'), function(i){ return i.getAttribute('src'); });
      var n = srcs.length, idx = 0;
      var backdrop = box.querySelector('.vBackdrop'), now = box.querySelector('.gNow');
      var dots = box.querySelectorAll('.gDots i'), prev = box.querySelector('.gPrev'), next = box.querySelector('.gNext');
      function locked(){ return box.classList.contains('sensitive') && !box.classList.contains('revealed'); }

      // ----- In-post gallery -----
      function setIdx(i){
        idx = i;
        if (now) now.textContent = i + 1;
        Array.prototype.forEach.call(dots, function(d, k){ d.classList.toggle('on', k === i); });
        if (prev) prev.disabled = i === 0;
        if (next) next.disabled = i === n - 1;
        if (backdrop) backdrop.style.backgroundImage = "url('" + srcs[i].replace(/'/g, "%27") + "')";
      }
      function go(i){ track.scrollTo({ left: i * track.clientWidth, behavior: 'smooth' }); }
      if (n > 1) {
        var t = null;
        track.addEventListener('scroll', function(){
          clearTimeout(t);
          t = setTimeout(function(){ setIdx(Math.round(track.scrollLeft / Math.max(1, track.clientWidth))); }, 60);
        }, { passive: true });
        prev.addEventListener('click', function(e){ e.stopPropagation(); go(Math.max(0, idx - 1)); });
        next.addEventListener('click', function(e){ e.stopPropagation(); go(Math.min(n - 1, idx + 1)); });
        setIdx(0);
      }

      // ----- Lightbox -----
      var lb = null, lastTap = 0;
      function close(){
        if (!lb) return;
        lb.classList.remove('open'); document.body.classList.remove('vLocked');
        var el = lb; lb = null; setTimeout(function(){ el.remove(); }, 220);
        document.removeEventListener('keydown', keys);
      }
      function keys(e){
        if (!lb) return;
        var lt = lb.querySelector('.lbTrack');
        if (e.key === 'Escape') close();
        if (e.key === 'ArrowRight') lt.scrollBy({ left: lt.clientWidth, behavior: 'smooth' });
        if (e.key === 'ArrowLeft') lt.scrollBy({ left: -lt.clientWidth, behavior: 'smooth' });
      }
      function open(start){
        if (locked()) return;
        lb = document.createElement('div');
        lb.className = 'lb';
        var html = '<div class="lbTrack">';
        srcs.forEach(function(){ html += '<div class="lbScroll"><img alt="Photo" /></div>'; });
        html += '</div>' + (n > 1 ? '<div class="lbCount"><span>' + (start + 1) + '</span>/' + n + '</div>' : '') +
          '<button class="lbClose" type="button" aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button>' +
          '<div class="lbHint">Double-tap to zoom</div>';
        lb.innerHTML = html;
        var imgs = lb.querySelectorAll('.lbScroll img');
        srcs.forEach(function(s, i){ imgs[i].src = s; });
        document.body.appendChild(lb); document.body.classList.add('vLocked');
        var lt = lb.querySelector('.lbTrack'), cnt = lb.querySelector('.lbCount span');
        lt.scrollLeft = start * lt.clientWidth;
        requestAnimationFrame(function(){ lt.scrollLeft = start * lt.clientWidth; lb.classList.add('open'); });
        lt.addEventListener('scroll', function(){ if (cnt) cnt.textContent = Math.round(lt.scrollLeft / Math.max(1, lt.clientWidth)) + 1; }, { passive: true });
        lb.querySelector('.lbClose').addEventListener('click', function(e){ e.stopPropagation(); close(); });
        lt.addEventListener('click', function(e){
          var stamp = Date.now(), img = e.target.tagName === 'IMG' ? e.target : null;
          if (img && stamp - lastTap < 320) {
            // Double tap / double click: zoom in on that spot, or back out.
            var sc = img.parentNode, r = img.getBoundingClientRect();
            var fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
            var z = sc.classList.toggle('zoomed');
            lb.classList.toggle('zoomed', z);
            if (z) requestAnimationFrame(function(){
              sc.scrollLeft = fx * sc.scrollWidth - sc.clientWidth / 2;
              sc.scrollTop = fy * sc.scrollHeight - sc.clientHeight / 2;
            });
            lastTap = 0; return;
          }
          lastTap = stamp;
          if (!img) setTimeout(function(){ if (lastTap === stamp && lb && !lb.classList.contains('zoomed')) close(); }, 330);
        });
        document.addEventListener('keydown', keys);
      }
      box.addEventListener('click', function(e){
        if (e.target.closest('.revealBtn') || e.target.closest('.gNav')) return;
        open(idx);
      });
      box.addEventListener('keydown', function(e){
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(idx); }
        if (n > 1 && e.key === 'ArrowRight') go(Math.min(n - 1, idx + 1));
        if (n > 1 && e.key === 'ArrowLeft') go(Math.max(0, idx - 1));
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

/* ---------------- Helpers ---------------- */

function text(msg, status = 200) {
  return new Response(String(msg), {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function notFoundPage(appName, siteUrl, webUrl) {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#0E141D" />
  <title>Post not found — ${escapeHtml(appName)}</title>
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0E141D; color: #F2F5F9; min-height: 100vh; margin: 0;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 14px; padding: 24px; text-align: center; }
    h1 { font-size: 22px; letter-spacing: -0.02em; }
    p { color: rgba(148,161,178,0.8); font-size: 14px; max-width: 320px; line-height: 1.5; }
    a { display: inline-flex; margin-top: 8px; background: linear-gradient(135deg,#F25A1F,#FF7A3C);
      color: #fff; text-decoration: none; font-weight: 800; padding: 12px 26px;
      border-radius: 999px; font-size: 14px; }
  </style>
</head>
<body>
  <img src="/app-icon.png" alt="${escapeHtml(appName)}" style="width:64px;height:64px;border-radius:16px;box-shadow:0 10px 30px rgba(36,89,245,.35)" />
  <h1>This post is no longer available</h1>
  <p>It may have been removed by its author. Discover more aviation content on ${escapeHtml(appName)}.</p>
  <a href="${escapeHtml(siteUrl)}">Visit ${escapeHtml(appName)}</a>
</body>
</html>`;
  return new Response(html, {
    status: 404,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** "My first 777 at Polderbaan!" → "my-first-777-at-polderbaan" */
function slugify(t) {
  return String(t || "")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

async function fetchOne({ supabaseUrl, serviceRoleKey, table, filter, select }) {
  const qp = new URLSearchParams();
  qp.set("select", select);
  qp.set("limit", "1");

  const url = `${supabaseUrl}/rest/v1/${encodeURIComponent(table)}?${filter}&${qp.toString()}`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      Accept: "application/json",
    },
  });

  if (!res.ok) return null;

  const data = await res.json();
  return data?.[0] || null;
}

function pickHero(post, siteUrl) {
  const mediaType = safeText(post.media_type);
  const mediaUrl = pickFirstHttp(post.media_url);
  const thumbUrl = pickFirstHttp(post.thumbnail_url);

  if (mediaType === "video" && mediaUrl) {
    return { type: "video", url: mediaUrl, poster: thumbUrl || "" };
  }
  if (mediaType === "image" && mediaUrl) {
    return { type: "image", url: mediaUrl, poster: mediaUrl, images: mediaList(post.media_url) };
  }
  if (thumbUrl) return { type: "image", url: thumbUrl, poster: thumbUrl };

  return { type: "none", url: "", poster: "" };
}

function renderHero(hero, mediaType, isNsfw, isSpoiler) {
  if (hero.type === "none") return "";

  const sensitive = isNsfw || isSpoiler;
  const sensitiveLabel = isNsfw ? "NSFW content" : "Spoiler";
  const heroClass = sensitive ? "hero sensitive" : "hero";

  const overlay = sensitive
    ? `<div class="sensitiveOverlay">
        <div class="sensitiveLabel">${escapeHtml(sensitiveLabel)}</div>
        <button class="revealBtn" id="revealBtn" type="button">Reveal</button>
      </div>`
    : "";

  const badge =
    hero.type === "video"
      ? `<div class="hero-badge">Video</div>`
      : "";

  if (hero.type === "video") {
    // Own player (like the app) instead of Apple's built-in controls.
    const I = {
      play: `<svg class="i-play" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.8v14.4c0 .8.9 1.3 1.6.9l11.3-7.2c.6-.4.6-1.3 0-1.7L8.6 3.9C7.9 3.5 7 4 7 4.8z"/></svg>`,
      pause: `<svg class="i-pause" viewBox="0 0 24 24" fill="currentColor"><rect x="5.5" y="4" width="4.5" height="16" rx="1.4"/><rect x="14" y="4" width="4.5" height="16" rx="1.4"/></svg>`,
      sound: `<svg class="i-sound" viewBox="0 0 24 24" fill="currentColor"><path d="M4 9.5v5c0 .6.4 1 1 1h3l4.3 3.6c.7.5 1.7.1 1.7-.8V5.7c0-.9-1-1.3-1.7-.8L8 8.5H5c-.6 0-1 .4-1 1z"/><path d="M17 8.5a5 5 0 0 1 0 7M19.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`,
      muted: `<svg class="i-muted" viewBox="0 0 24 24" fill="currentColor"><path d="M4 9.5v5c0 .6.4 1 1 1h3l4.3 3.6c.7.5 1.7.1 1.7-.8V5.7c0-.9-1-1.3-1.7-.8L8 8.5H5c-.6 0-1 .4-1 1z"/><path d="M17 9.5l5 5M22 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`,
      grow: `<svg class="i-grow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5"/></svg>`,
      shrink: `<svg class="i-shrink" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10h-6V4M4 14h6v6M14 10l6.5-6.5M10 14l-6.5 6.5"/></svg>`,
      replay: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/></svg>`,
      logo: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l10.5-6.5z"/></svg>`,
    };
    const poster = hero.poster ? escapeHtml(hero.poster) : "";
    return `
      <div class="${heroClass} ozPlayer" id="heroEl" data-sensitive="${sensitive ? "1" : "0"}">
        ${poster ? `<div class="vBackdrop" style="background-image:url('${poster}')"></div>` : ""}
        <video playsinline webkit-playsinline muted preload="metadata"
          ${poster ? `poster="${poster}"` : ""}
          src="${escapeHtml(hero.url)}"></video>
        <div class="vScrim"></div>
        <div class="vTap"></div>
        <div class="vSpinner"></div>
        <button class="vBigPlay" type="button" aria-label="Play video">${I.play}</button>
        <div class="vFlash"></div>
        <div class="vMini"><i></i></div>
        <button class="vMute" type="button" aria-label="Sound on/off">${I.sound}${I.muted}</button>
        <div class="vBar">
          <button class="vBtn" type="button" data-v="toggle" aria-label="Play/pause">${I.play}${I.pause}</button>
          <div class="vTrack" aria-label="Seek"><div class="rail"></div><div class="buf"></div><div class="fill"></div><div class="knob"></div></div>
          <span class="vTime">0:00</span>
          <button class="vBtn" type="button" data-v="mute" aria-label="Sound on/off">${I.sound}${I.muted}</button>
          <button class="vBtn" type="button" data-v="expand" aria-label="Full screen">${I.grow}${I.shrink}</button>
        </div>
        <div class="vEnd">
          <button class="vEndBtn" type="button" data-v="replay"><span class="ring">${I.replay}</span>Replay</button>
          <a class="vEndBtn accent" href="#" id="endOpenBtn"><span class="ring">${I.logo}</span>Open in app</a>
        </div>
        <div class="vError">This video can't be played here<span>Open it in the Ozvion app instead.</span></div>
        ${overlay}
      </div>`;
  }
  const images = (hero.images && hero.images.length ? hero.images : [hero.url]).slice(0, 10);
  const many = images.length > 1;
  const first = escapeHtml(images[0]);
  const slides = images.map((u, i) =>
    `<div class="gSlide"><img class="heroMedia" src="${escapeHtml(u)}" alt="Photo ${i + 1} of ${images.length}" ${i ? 'loading="lazy"' : 'loading="eager"'} /></div>`
  ).join("");
  return `
    <div class="${heroClass} ozPhoto${many ? " ozGallery" : ""}" id="heroEl" role="button" tabindex="0" aria-label="View photo full size">
      <div class="vBackdrop" style="background-image:url('${first}')"></div>
      <div class="gTrack">${slides}</div>
      ${many ? `
      <div class="gCount"><span class="gNow">1</span>/${images.length}</div>
      <button class="gNav gPrev" type="button" aria-label="Previous photo"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>
      <button class="gNav gNext" type="button" aria-label="Next photo"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg></button>
      <div class="gDots">${images.map((_, i) => `<i${i ? "" : ' class="on"'}></i>`).join("")}</div>` : ""}
      <span class="pZoom" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5"/></svg></span>
      ${overlay}
    </div>`;
}

function buildDescription(body, isNsfw, isSpoiler) {
  const tags = [];
  if (isNsfw) tags.push("NSFW");
  if (isSpoiler) tags.push("Spoiler");
  const prefix = tags.length ? `[${tags.join(" · ")}] ` : "";
  const t = body
    ? stripAndTrim(String(body), 160)
    : "Join the aviation community — spotting, streams and more on Ozvion.";
  return prefix + t;
}

function stripAndTrim(s, maxLen) {
  const stripped = s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (stripped.length <= maxLen) return stripped;
  return stripped.slice(0, maxLen - 1).trimEnd() + "…";
}

function safeText(v) {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

// media_url holds one link, a comma list ("a,b") or a JSON array ('["a","b"]').
function mediaList(v) {
  const s = safeText(v);
  if (!s) return [];
  let list = null;
  if (s.startsWith("[")) {
    try { const j = JSON.parse(s); if (Array.isArray(j)) list = j.map((x) => safeText(x)); } catch (_) {}
  }
  if (!list) list = s.split(",").map((x) => x.trim());
  return list.filter((x) => /^https?:\/\//.test(x));
}

function pickFirstHttp(v) {
  return mediaList(v)[0] || "";
}

function normalizeHandle(handle, fallbackName) {
  // App shows communities as "o/elal" — mirror that here.
  let h = safeText(handle);
  if (!h) return `o/${fallbackName.toLowerCase().replace(/\s+/g, "")}`;
  h = h.replace(/^\/+/, "");
  return h.startsWith("o/") ? h : `o/${h}`;
}

function joinUrl(base, path) {
  const p = safeText(path);
  if (!p) return base;
  return `${base}/${p.replace(/^\/+/, "")}`;
}

function svgDataUri(svg) {
  return `data:image/svg+xml,${svg.replace(/#/g, "%23").replace(/"/g, "'")}`;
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

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function timeAgo(isoString) {
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return "";

  const seconds = Math.floor((Date.now() - d.getTime()) / 1000);
  const abs = Math.max(0, seconds);

  const units = [
    ["y", 31536000],
    ["mo", 2592000],
    ["d", 86400],
    ["h", 3600],
    ["m", 60],
  ];

  for (const [name, secs] of units) {
    const v = Math.floor(abs / secs);
    if (v >= 1) return `${v}${name} ago`;
  }
  return "just now";
}
