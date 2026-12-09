import nodemailer from 'nodemailer';
import process from 'node:process';

export const createOtpMailer = (env = process.env, createTransport = nodemailer.createTransport) => {
    let transporter;
    return async ({ to, code }) => {
        if (env.OTP_DEV_MODE === 'true') {
            console.info(`[OTP dev mode] Verification code for ${to}: ${code}`);
            return { devCode: code };
        }

        const host = env.SMTP_HOST?.trim();
        const user = env.SMTP_USER?.trim();
        const password = env.SMTP_PASSWORD;
        const from = env.EMAIL_FROM?.trim();
        const port = Number(env.SMTP_PORT || 587);
        const secure = env.SMTP_SECURE === 'true';

        if (!host || !user || !password || !from || !Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error('Email delivery is not configured');
        }

        transporter ??= createTransport({ host, port, secure, requireTLS: true, auth: { user, pass: password }, tls: { minVersion: 'TLSv1.2' } });
        const result = await transporter.sendMail({
            from,
            to,
            subject: 'Verify your CCAR email address',
            text: `Your CCAR verification code is ${code}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
            html: `<p>Your CCAR verification code is <strong>${code}</strong>.</p><p>It expires in 10 minutes. If you did not request this code, you can ignore this email.</p>`
        });
        if (!result.accepted?.includes(to) || result.rejected?.includes(to)) throw new Error('SMTP server rejected the recipient');
    };
};

export const sendVerificationEmail = createOtpMailer();
