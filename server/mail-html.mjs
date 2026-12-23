/**
 * Parte HTML de los correos de 7ots: logo y nombre arriba y el mismo texto del correo, escapado.
 * El texto plano se sigue mandando siempre. El logo es PNG porque Gmail y Outlook no muestran SVG.
 */
const LOGO = 'https://7ots.com/brand/apple-touch-icon.png';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Remitente visible de los correos de la plataforma. */
export const MAIL_NAME = '7ots';

/**
 * @param {string} text  texto plano del correo
 * @param {{ url?: string, label?: string }} [o]  la única URL que se vuelve enlace y, con label, botón:
 *   lo demás puede venir de un visitante y queda como texto.
 */
export function mailHtml(text, { url, label } = {}) {
  const link = url && `<a href="${esc(url)}" style="color:#5b47f0;word-break:break-all">${esc(url)}</a>`;
  const button = url && label
    ? `<a href="${esc(url)}" style="display:inline-block;background:#5b47f0;color:#ffffff;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:10px">${esc(label)}</a><br><span style="display:inline-block;margin-top:10px;font-size:12px">${link}</span>`
    : link;
  const body = String(text ?? '').trim().split(/\n\s*\n/)
    .map((p) => {
      const html = esc(p).replace(/\n/g, '<br>');
      return `<p style="margin:0 0 16px">${url ? html.split(esc(url)).join(button) : html}</p>`;
    })
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"></head>
<body style="margin:0;padding:0;background:#f5f4fb"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f4fb"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding:0 4px 16px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td valign="middle" style="padding:0 10px 0 0"><img src="${LOGO}" width="40" height="40" alt="" style="display:block;border:0;border-radius:9px"></td><td valign="middle" style="font:700 18px/24px ${FONT};color:#1e1850">${MAIL_NAME}</td></tr></table></td></tr>
<tr><td style="background:#ffffff;border:1px solid #e3e0f3;border-radius:12px;padding:24px 26px 8px;font:15px/1.6 ${FONT};color:#1e1850;word-break:break-word">${body}</td></tr>
</table></td></tr></table></body></html>`;
}
