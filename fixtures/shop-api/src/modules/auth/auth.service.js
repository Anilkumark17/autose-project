"use strict";

const jwt = require("jsonwebtoken");
const config = require("../../config");
const User = require("./user.model");
const { AppError, NotFoundError } = require("../../shared/errors");
const emailService = require("../notify/email.service");

async function registerUser({ email, password, name }) {
  const existing = await User.findOne({ email });
  if (existing) {
    throw new AppError("Email already registered", 409, "EMAIL_TAKEN");
  }
  const passwordHash = await User.hashPassword(password);
  const user = await User.create({ email, passwordHash, name });
  await emailService.sendWelcome(user.email, user.name);
  return sanitizeUser(user);
}

async function loginUser({ email, password }) {
  const user = await User.findOne({ email }).select("+passwordHash");
  if (!user || !(await user.verifyPassword(password))) {
    throw new AppError("Invalid credentials", 401, "INVALID_CREDENTIALS");
  }
  user.lastLoginAt = new Date();
  await user.save();
  const token = signToken(user);
  return { user: sanitizeUser(user), token };
}

async function findUserById(id) {
  return User.findById(id);
}

function signToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role }, config.jwt.secret, {
    expiresIn: config.jwt.expiresIn,
  });
}

function sanitizeUser(doc) {
  return {
    id: String(doc._id),
    email: doc.email,
    name: doc.name,
    role: doc.role,
  };
}

module.exports = {
  registerUser,
  loginUser,
  findUserById,
  sanitizeUser,
};