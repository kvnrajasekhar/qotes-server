"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.forgotPasswordLink = void 0;
const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const forgotPasswordLink = async (userMail, link) => {
    console.log('inside forgot mailer', link);
    const apiKey = process.env.BREVO_API_KEY;
    if (!apiKey) {
        throw new Error('BREVO_API_KEY environment variable is missing');
    }
    const senderEmail = process.env.EMAIL || 'qotes.alerts@gmail.com';
    const logoUrl = 'https://lh3.googleusercontent.com/u/0/d/1UJxanHMEJRrR-9sSgoZHawGGPaRBfqu5=w1920-h1080-iv1';
    const htmlContent = `
    <div style="background-color: #f4f4f4; padding: 40px 20px; font-family: Arial, Helvetica, sans-serif;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 10px; box-shadow: 0 8px 20px rgba(0,0,0,0.08); padding: 30px;">
        <div style="text-align: center; margin-bottom: 20px;">
          <img src="${logoUrl}" alt="Qotes Logo" style="width: 60px; height: auto;" />
        </div>
        <h2 style="text-align: center; color: #333333; margin-bottom: 10px;">
          Reset Your Password
        </h2>
        <p style="text-align: center; color: #555555; font-size: 14px; line-height: 1.6; margin-bottom: 25px;">
          We received a request to reset your password for your Qotes account.
          Click the button below to create a new password.
        </p>
        <div style="text-align: center;">
          <a href="${link}" style="display: inline-block; padding: 12px 26px; background-color: #000000; color: #ffffff; text-decoration: none; border-radius: 6px; font-size: 14px; font-weight: bold;">
            Reset Password
          </a>
        </div>
        <p style="margin-top: 25px; font-size: 12px; color: #777777; text-align: center; line-height: 1.5;">
          If the button doesn't work, copy and paste this link into your browser:<br />
          <span style="word-break: break-all; color: #e63946;">${link}</span>
        </p>
        <hr style="border: none; border-top: 1px solid #eeeeee; margin: 30px 0;" />
        <p style="text-align: center; font-size: 12px; color: #999999; line-height: 1.6;">
          This password reset link is valid for 15 minutes. If you did not request a password reset, please ignore this email.
        </p>
        <p style="text-align: center; font-size: 12px; color: #aaaaaa; margin-top: 15px;">
          — Qotes Security Team
        </p>
      </div>
    </div>
  `;
    try {
        const response = await fetch(BREVO_API_URL, {
            method: 'POST',
            headers: {
                accept: 'application/json',
                'api-key': apiKey,
                'content-type': 'application/json',
            },
            body: JSON.stringify({
                sender: {
                    name: 'Qotes Security',
                    email: senderEmail,
                },
                to: [{ email: userMail }],
                subject: 'Forgot Password - Reset Link',
                htmlContent,
            }),
            signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) {
            const errorBody = await response.text();
            throw new Error(`Brevo API error (${response.status}): ${errorBody}`);
        }
        const data = (await response.json());
        console.log('Forgot password email sent via Brevo:', data.messageId);
    }
    catch (err) {
        console.error('Error in sending forgot password mail:', err);
        throw err;
    }
};
exports.forgotPasswordLink = forgotPasswordLink;
//# sourceMappingURL=forgotPasswordMailer.js.map