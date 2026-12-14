/**
 * Poket Star POS - Cybersecurity Hardening Middleware
 * Enterprise-grade defensive security layer protecting against OWASP Top 10 vulnerabilities
 */

const crypto = require('crypto');
const path = require('path');

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

// Zero-dependency in-memory rate limiter factory
function createRateLimiter({ windowMs = 60000, max = 100, message = {} }) {
  const hits = new Map();
  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const key = req.ip || (req.connection && req.connection.remoteAddress) || 'local';
    let entry = hits.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      return res.status(429).json(message);
    }
    if (hits.size > 2000) {
      for (const [k, v] of hits.entries()) {
        if (now > v.resetAt) hits.delete(k);
      }
    }
    next();
  };
}

// 1. Rate Limiting Configurations
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30, // Limit each IP to 30 login requests per windowMs
  message: {
    status: 'error',
    code: 'RATE_LIMIT_EXCEEDED',
    error: 'Too many login attempts from this IP address. Please wait 15 minutes before trying again.'
  }
});

const apiLimiter = createRateLimiter({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 300, // Limit each IP to 300 requests per minute
  message: {
    status: 'error',
    code: 'API_RATE_LIMIT_EXCEEDED',
    error: 'Too many API requests. Please slow down.'
  }
});

const printerLimiter = createRateLimiter({
  windowMs: 1 * 60 * 1000,
  max: 60, // Limit printer spooling to 60 jobs per minute
  message: {
    status: 'error',
    code: 'PRINTER_RATE_LIMIT_EXCEEDED',
    error: 'Print job rate limit reached. Please wait before spooling additional receipts.'
  }
});

// 2. Input Sanitization Helpers
function sanitizeString(input, maxLength = 255) {
  if (typeof input !== 'string') return '';
  return input
    .trim()
    .replace(/[<>]/g, '') // Strip angle brackets to prevent basic XSS
    .substring(0, maxLength);
}

function sanitizeHtml(input) {
  if (typeof input !== 'string') return '';
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#x27;',
    "/": '&#x2F;'
  };
  return input.replace(/[&<>"'/]/g, m => map[m]);
}

/**
 * Validates and sanitizes OS printer names to prevent Command Injection
 * Disallows characters: ; & | ` $ \ \n \r < > " '
 */
function sanitizePrinterName(name) {
  if (!name || typeof name !== 'string') return '';
  const cleaned = name.trim();
  // Only allow alphanumeric, space, hyphens, underscores, dots, hash, parentheses
  if (/^[a-zA-Z0-9_\-\.\#\(\)\s]+$/.test(cleaned) && cleaned.length <= 100) {
    return cleaned.replace(/["'`$\\]/g, '');
  }
  return '';
}

/**
 * Validates IPv4 address string to prevent network socket injection
 */
function isValidIpv4(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every(p => {
    const num = parseInt(p, 10);
    return !isNaN(num) && num >= 0 && num <= 255 && String(num) === p;
  });
}

/**
 * Validates network port (1-65535)
 */
function isValidPort(port) {
  const num = parseInt(port, 10);
  return !isNaN(num) && num >= 1 && num <= 65535;
}

/**
 * Safe Path Resolution - Prevents Directory Traversal Attacks
 */
function resolveSafePath(baseDir, requestedFilename) {
  if (!requestedFilename || typeof requestedFilename !== 'string') return null;
  if (requestedFilename.includes('\0') || requestedFilename.includes('..') || /[\/\\]/.test(requestedFilename)) {
    return null;
  }
  const safeFilename = path.basename(requestedFilename).replace(/[^a-zA-Z0-9_\-\.]/g, '_');
  if (!safeFilename || safeFilename === '.' || safeFilename === '..') return null;
  const resolvedBase = path.resolve(baseDir);
  const targetPath = path.resolve(resolvedBase, safeFilename);

  if (targetPath === resolvedBase || targetPath.startsWith(resolvedBase + path.sep)) {
    return targetPath;
  }
  return null;
}

// Scrypt PIN / Password Hashing & Verification (zero plaintext exposure)
function hashPinScrypt(secret) {
  const raw = String(secret || '').trim();
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPinSecret(plainSecret, userRecord) {
  if (!userRecord || plainSecret === undefined || plainSecret === null) return false;
  const candidate = String(plainSecret).trim();
  if (!candidate) return false;

  if (typeof userRecord.pinHash === 'string' && userRecord.pinHash.startsWith('scrypt$')) {
    const parts = userRecord.pinHash.split('$');
    if (parts.length === 3) {
      const [, salt, storedHex] = parts;
      try {
        const derivedBuf = crypto.scryptSync(candidate, salt, 32);
        const storedBuf = Buffer.from(storedHex, 'hex');
        if (derivedBuf.length === storedBuf.length && crypto.timingSafeEqual(derivedBuf, storedBuf)) {
          return true;
        }
      } catch (e) {
        return false;
      }
    }
  }

  const legacy = userRecord.pin !== undefined ? userRecord.pin : (userRecord.password !== undefined ? userRecord.password : '');
  if (legacy !== undefined && legacy !== null && String(legacy).trim() !== '') {
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(String(legacy).trim(), 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }
  return false;
}

function sanitizeUserPublic(user) {
  if (!user || typeof user !== 'object') return null;
  const { pin, password, pinHash, passwordHash, ...safe } = user;
  return safe;
}

// 3. Cryptographic Token Generator and Verifier
function generateSecureToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + (24 * 60 * 60), // 24 hours
    nonce: crypto.randomBytes(16).toString('hex')
  })).toString('base64url');

  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');

  return `${header}.${body}.${signature}`;
}

function verifySecureToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [header, body, signature] = parts;
  const expectedSignature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expectedSignature, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) {
      return null; // Expired
    }
    return decoded;
  } catch (e) {
    return null;
  }
}

// 4. Authentication & Authorization Middleware
function authenticateUser(req, res, next) {
  const authHeader = req.headers.authorization;
  let token = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  } else if (req.cookies && req.cookies.pos_auth_token) {
    token = req.cookies.pos_auth_token;
  }

  if (!token) {
    req.user = null;
    return next();
  }

  const user = verifySecureToken(token);
  req.user = user || null;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      status: 'error',
      code: 'UNAUTHORIZED',
      error: 'Authentication required. Please sign in.'
    });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      status: 'error',
      code: 'UNAUTHORIZED',
      error: 'Authentication required. Please sign in.'
    });
  }
  if (String(req.user.role || '').toLowerCase() !== 'admin') {
    return res.status(403).json({
      status: 'error',
      code: 'FORBIDDEN',
      error: 'Administrative permissions required for this operation.'
    });
  }
  next();
}

function requireRole(...allowedRoles) {
  const normalized = allowedRoles.flat().map(r => String(r).toLowerCase());
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        status: 'error',
        code: 'UNAUTHORIZED',
        error: 'Authentication required. Please sign in.'
      });
    }
    const role = String(req.user.role || '').toLowerCase();
    if (!normalized.includes(role)) {
      return res.status(403).json({
        status: 'error',
        code: 'FORBIDDEN',
        error: 'Insufficient permissions for this operation.'
      });
    }
    next();
  };
}

// 5. Security Headers Setup (Zero-Dependency Helmet Equivalent)
function securityHeadersMiddleware(req, res, next) {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  res.setHeader('X-Download-Options', 'noopen');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Origin-Agent-Cluster', '?1');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '0');
  next();
}

module.exports = {
  JWT_SECRET,
  authLimiter,
  apiLimiter,
  printerLimiter,
  sanitizeString,
  sanitizeHtml,
  sanitizePrinterName,
  isValidIpv4,
  isValidPort,
  resolveSafePath,
  hashPinScrypt,
  verifyPinSecret,
  sanitizeUserPublic,
  generateSecureToken,
  verifySecureToken,
  authenticateUser,
  requireAuth,
  requireAdmin,
  requireRole,
  securityHeadersMiddleware
};
