import { Resend } from "resend";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const FROM_EMAIL = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:3000";

const resend = RESEND_API_KEY ? new Resend(RESEND_API_KEY) : null;

const emailHtmlEscapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeEmailHtml = (value: string) =>
  value.replace(/[&<>"']/g, character => emailHtmlEscapes[character]);

export const sendPasswordResetEmail = async (to: string, nombre: string, token: string) => {
  const resetUrl = `${FRONTEND_URL}/reset-password/${token}`;
  const safeName = escapeEmailHtml(nombre);
  const safeResetUrl = escapeEmailHtml(resetUrl);

  if (!resend) {
    // Sin API key configurada: no se envía el email, pero no rompe el flujo (dev/local).
    // En producción el link no va al log: con él cualquiera cambia la contraseña.
    console.warn(
      process.env.NODE_ENV === 'production'
        ? `[email] RESEND_API_KEY no configurada. No se envió el link de recuperación para ${to}`
        : `[email] RESEND_API_KEY no configurada. Link de recuperación para ${to}: ${resetUrl}`
    );
    return;
  }

  await resend.emails.send({
    from: FROM_EMAIL,
    to,
    subject: "Recuperar contraseña - Examline",
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto;">
        <h2 style="color: #1E2955;">Recuperar contraseña</h2>
        <p>Hola ${safeName},</p>
        <p>Recibimos una solicitud para restablecer tu contraseña en Examline. Si no fuiste vos, ignorá este email.</p>
        <p>
          <a href="${safeResetUrl}" style="display:inline-block;padding:12px 24px;background:#1E2955;color:#fff;text-decoration:none;border-radius:8px;">
            Restablecer contraseña
          </a>
        </p>
        <p style="color:#666; font-size:0.85rem;">Este link expira en 1 hora.</p>
      </div>
    `,
  });
};
