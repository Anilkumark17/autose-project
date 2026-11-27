"use strict";

const nodemailer = require("nodemailer");
const config = require("../../config");
const logger = require("../../shared/logger");

const transporter = nodemailer.createTransport({
  host: config.mail.smtpHost,
  port: 587,
  secure: false,
});

async function sendMail({ to, subject, html }) {
  try {
    await transporter.sendMail({
      from: config.mail.from,
      to,
      subject,
      html,
    });
    logger.debug("email_sent", { to, subject });
  } catch (err) {
    logger.warn("email_failed", { to, subject, message: err.message });
  }
}

async function sendWelcome(email, name) {
  await sendMail({
    to: email,
    subject: "Welcome to Shop API",
    html: `<p>Hi ${name}, thanks for joining our storefront.</p>`,
  });
}

async function sendOrderReceipt(email, order) {
  await sendMail({
    to: email,
    subject: `Receipt for order ${order._id || order.id}`,
    html: `<p>Your order total was $${(order.totalCents / 100).toFixed(2)}.</p>`,
  });
}

async function sendPaymentFailed(email, paymentId) {
  await sendMail({
    to: email,
    subject: "Payment could not be processed",
    html: `<p>We could not complete payment ${paymentId}. Please try again.</p>`,
  });
}

module.exports = { sendMail, sendWelcome, sendOrderReceipt, sendPaymentFailed };