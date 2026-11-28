import { WebError } from "./protocol.ts";
import { headers } from "./web-access.ts";
import { webAsset } from "./web-assets.ts";

export async function loginPage(request: Request, framed: boolean, status = 200, retryAfter?: number): Promise<Response> {
  const url = new URL(request.url);
  const requested = url.searchParams.get("lang");
  const preferred = request.headers.get("Accept-Language")?.match(/^(?:[a-z]{2,3})(?=[-,;]|$)/i)?.[0]?.toLowerCase();
  const en = requested === "en" || (requested !== "zh" && preferred !== "zh");
  const tr = (zh: string, english: string) => en ? english : zh;
  const path = framed ? "/auth/reauth" : "/auth/login";
  const error = status === 401 ? tr("密码不正确。请重试。", "Incorrect password. Try again.")
    : status === 429 ? tr("尝试次数过多。请稍候再试。", "Too many attempts. Wait a moment and try again.")
    : status === 503 ? tr("登录会话已满。请稍后再试。", "Too many active sign-ins. Try again later.")
    : status === 400 ? tr("请检查密码后重试。", "Check your password and try again.") : "";
  const copy: Record<string, string> = {
    lang: tr("zh-CN", "en"), framed: framed ? " data-framed" : "", otherLang: tr("en", "zh-CN"), other: tr("English", "简体中文"),
    switch: `${path}?lang=${tr("en", "zh")}`, action: `${path}?lang=${tr("zh", "en")}`,
    title: framed ? tr("重新登录", "Sign in again") : tr("登录工作台", "Sign in to your workbench"),
    intro: framed ? tr("登录已失效。草稿仍在此页面，不会自动发送。", "Your sign-in expired. Your draft is still on this page and won’t be sent automatically.")
      : tr("输入此 OmO Web 实例配置的访问密码。", "Enter the access password configured for this OmO Web instance."),
    password: tr("访问密码", "Access password"),
    remember: tr("在此设备上保持登录 7 天", "Stay signed in on this device for 7 days"),
    submit: tr("登录", "Sign in"),
    error: error ? `<p id="login-error" class="login-error" role="alert">${error}</p>` : "",
    invalid: error ? ' aria-describedby="login-error"' : "",
  };
  const template = webAsset("/auth/login")!;
  if (!(await template.exists())) throw new WebError(404, "missing_asset", "静态资源不存在，请先执行 bun run build。");
  const html = (await template.text()).replace(/\{\{(\w+)\}\}/g, (_, key: string) => copy[key] ?? "");
  return new Response(html, { status, headers: {
    ...headers, "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "same-origin",
    ...(framed ? {
      "Content-Security-Policy": headers["Content-Security-Policy"].replace("frame-ancestors 'none'", "frame-ancestors 'self'"),
      "X-Frame-Options": "SAMEORIGIN",
    } : {}),
    ...(retryAfter === undefined ? {} : { "Retry-After": String(retryAfter) }),
  } });
}
