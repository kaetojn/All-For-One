// Sending email. Tests set env.MAILER; production uses Resend; with neither, the message is logged (local preview).

export function mailer(env) {
  if (env.MAILER) return env.MAILER;
  if (env.RESEND_API_KEY) {
    return {
      async send({ to, subject, text }) {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: env.EMAIL_FROM, to, subject, text }),
        });
        if (!res.ok) throw new Error(`Email send failed (${res.status}).`);
      },
    };
  }
  return { async send({ to, subject, text }) { console.log(`[email] to=${to} subject=${subject}\n${text}`); } };
}
