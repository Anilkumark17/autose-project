"use strict";

const jwt = require("jsonwebtoken");
const config = require("../config");
const { UnauthorizedError } = require("../shared/errors");
const authService = require("../modules/auth/auth.service");

async function requireAuth(req, _res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) {
      throw new UnauthorizedError("Missing bearer token");
    }
    const payload = jwt.verify(token, config.jwt.secret);
    const user = await authService.findUserById(payload.sub);
    if (!user) {
      throw new UnauthorizedError("User no longer exists");
    }
    req.user = { id: String(user._id), email: user.email, role: user.role };
    next();
  } catch (err) {
    next(err instanceof UnauthorizedError ? err : new UnauthorizedError("Invalid token"));
  }
}

function requireRole(role) {
  return (req, _res, next) => {
    if (!req.user || req.user.role !== role) {
      return next(new UnauthorizedError(`Requires role ${role}`));
    }
    next();
  };
}

module.exports = { requireAuth, requireRole };