// The look of the emails about deleting an account: the same dark card as the
// "Finish setting up" email in PostHog Workflows. Change both together.
// Email clients drop <style> blocks and modern CSS, so this is tables with
// inline styles.

// The StreamWizard mark the PostHog emails use too.
const LOGO_URL = "https://eu-media.posthog.com/uploaded_media/01a27f72-6e9a-0000-80e8-1522b4679b16";
const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';
const BODY_TEXT = `margin:0 0 12px;${FONT};font-size:16px;line-height:150%`;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Every value is plain text: it is escaped here. */
export function noticeHtml(content: {
  /** The line an inbox shows after the subject. */
  preview: string;
  label: string;
  title: string;
  greeting: string;
  paragraphs: string[];
  action: { title: string; body: string; button: string; url: string };
  closing: string;
  signature: string;
  footer: string;
}): string {
  const { action } = content;
  const url = escapeHtml(action.url);
  const paragraphs = content.paragraphs.map((p) => `<p style="${BODY_TEXT};color:#a1a1a1">${escapeHtml(p)}</p>`).join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(content.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#0a0a0a">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(content.preview)}</div>
<table ${TABLE} width="100%" bgcolor="#0a0a0a" style="background-color:#0a0a0a"><tr><td align="center" style="padding:40px 8px">
<table ${TABLE} width="560" style="width:100%;max-width:560px;text-align:left">
<tr><td style="padding:0 0 20px">
<table ${TABLE}><tr>
<td style="padding-right:10px;vertical-align:middle"><img src="${LOGO_URL}" width="28" height="28" alt="" style="display:block;border:0"></td>
<td style="vertical-align:middle;${FONT};font-size:17px;font-weight:600;color:#fafafa">StreamWizard</td>
</tr></table>
</td></tr>
<tr><td bgcolor="#171717" style="background-color:#171717;border:1px solid #262626;border-top:3px solid #9e7aff;padding:40px 36px 24px">
<p style="margin:0 0 8px;${FONT};font-size:12px;line-height:150%;font-weight:600;letter-spacing:0.12em;text-transform:uppercase;color:#9e7aff">${escapeHtml(content.label)}</p>
<h1 style="margin:0 0 16px;${FONT};font-size:28px;line-height:125%;font-weight:700;color:#fafafa">${escapeHtml(content.title)}</h1>
<p style="${BODY_TEXT};color:#e5e5e5">${escapeHtml(content.greeting)}</p>
${paragraphs}
<table ${TABLE} width="100%" style="width:100%;margin:20px 0;border-collapse:separate;background-color:#0f0f0f;border:1px solid #262626;border-radius:12px"><tr><td style="padding:20px">
<p style="margin:0 0 8px;${FONT};font-size:17px;font-weight:700;color:#fafafa">${escapeHtml(action.title)}</p>
<p style="margin:0 0 16px;${FONT};font-size:15px;line-height:140%;color:#e5e5e5">${escapeHtml(action.body)}</p>
<table ${TABLE}><tr><td bgcolor="#fafafa" style="border-radius:10px;background-color:#fafafa"><a href="${url}" style="display:inline-block;padding:12px 22px;${FONT};font-size:15px;font-weight:600;color:#171717;text-decoration:none;border-radius:10px">${escapeHtml(action.button)}</a></td></tr></table>
<p style="margin:14px 0 0;${FONT};font-size:13px;line-height:150%;color:#a1a1a1">Or open <a href="${url}" style="color:#b89dff">${url}</a></p>
</td></tr></table>
<p style="${BODY_TEXT};color:#a1a1a1">${escapeHtml(content.closing)}</p>
<p style="${BODY_TEXT};color:#e5e5e5">${escapeHtml(content.signature)}</p>
</td></tr>
<tr><td align="center" style="padding:20px 24px 0;${FONT};font-size:12px;line-height:150%;color:#8a8a8a">${escapeHtml(content.footer)}</td></tr>
</table>
</td></tr></table>
</body>
</html>`;
}
