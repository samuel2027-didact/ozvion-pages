// functions/s/[[code]].js — short share links: https://ozvion.app/s/<code>
// Counts the click and sends people to the readable post URL
// (/p/<code>/<title-slug>). With the app installed, iOS opens the app instead
// (apple-app-site-association has /s/*).

export async function onRequest(context) {
  const { params, env, request } = context;
  const siteUrl = String(env.SITE_URL || "https://ozvion.app").replace(/\/$/, "");
  const supabaseUrl = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || "");

  const raw = Array.isArray(params?.code) ? params.code[0] : params?.code;
  const code = String(raw || "").trim();
  // Only base62 codes reach the database query.
  if (!/^[0-9A-Za-z]{1,11}$/.test(code) || !supabaseUrl || !key) return notFound(context);

  const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" };
  const res = await fetch(
    `${supabaseUrl}/rest/v1/posts?short_code=eq.${code}&visibility=eq.public&select=id,title,short_code&limit=1`,
    { headers });
  const post = res.ok ? (await res.json())?.[0] : null;
  if (!post) return notFound(context);

  // Count real people, not link-preview bots (WhatsApp, iMessage, X, …).
  const ua = request.headers.get("user-agent") || "";
  if (!/bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|twitter|skype|linkedin|embedly|quora|pinterest|vkshare|redditbot/i.test(ua)) {
    context.waitUntil(fetch(`${supabaseUrl}/rest/v1/rpc/oz_count_link_click`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ p_post: post.id }),
    }).catch(() => {}));
  }

  const slug = slugify(post.title);
  const target = `${siteUrl}/p/${post.short_code || code}${slug ? `/${slug}` : ""}`;
  // 302 so every click is counted (a 301 would be cached by the browser).
  return new Response(null, { status: 302, headers: { Location: target, "Cache-Control": "no-store" } });
}

function slugify(t) {
  return String(t || "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

async function notFound(context) {
  try {
    const page = await context.env.ASSETS.fetch(new URL("/404.html", context.request.url));
    return new Response(page.body, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
