const jwt = require('jsonwebtoken');
const config = require('../config');
const { AppError } = require('../errors');

function requireAuth(req, _res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication token is missing.'));
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication token is missing.'));
  }

  try {
    const decoded = jwt.verify(token, config.jwtSecret);
    req.user = { id: decoded.sub, email: decoded.email };
    return next();
  } catch {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication token is invalid or expired.'));
  }
}

module.exports = { requireAuth };
