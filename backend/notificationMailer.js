import nodemailer from 'nodemailer';
import process from 'node:process';

export const isNotificationEmailEnabled = (env = process.env) => env.NOTIFICATION_EMAIL_ENABLED === 'true'
    && Boolean(env.SMTP_HOST?.trim() && env.SMTP_USER?.trim() && env.SMTP_PASSWORD && env.EMAIL_FROM?.trim());

export const createNotificationMailer = (env = process.env, createTransport = nodemailer.createTransport) => {
    let transporter;
    return async ({ to, subject, text }) => {
        const host = env.SMTP_HOST?.trim();
        const user = env.SMTP_USER?.trim();
        const password = env.SMTP_PASSWORD;
        const from = env.EMAIL_FROM?.trim();
        const port = Number(env.SMTP_PORT || 587);
        const secure = env.SMTP_SECURE === 'true';
        if (!host || !user || !password || !from || !Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error('Notification email delivery is not configured');
        }
        transporter ??= createTransport({ host, port, secure, requireTLS: true, auth: { user, pass: password }, tls: { minVersion: 'TLSv1.2' }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 });
        const result = await transporter.sendMail({ from, to, subject, text });
        if (!result.accepted?.includes(to) || result.rejected?.includes(to)) throw new Error('SMTP server rejected the recipient');
    };
};

export const sendNotificationEmail = createNotificationMailer();
