const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { authLimiter, sanitizeString, generateSecureToken, verifySecureToken, verifyPinSecret, hashPinScrypt } = require('../middleware/security');
const { getOrgUsers, saveOrgUsers } = require('../services/tenant.service');

const usersFilePath = path.join(__dirname, '../../users.json');

function getRootUsers() {
  try {
    if (fs.existsSync(usersFilePath)) {
      const data = fs.readFileSync(usersFilePath, 'utf8');
      const list = JSON.parse(data);
      if (Array.isArray(list)) return list;
    }
  } catch (err) {
    console.error('[Auth API] Error reading users.json:', err.message);
  }
  return [
    {
      id: 'USR-001',
      username: 'admin',
      name: 'Stevie Administrator',
      role: 'admin',
      pin: '1234',
      tillId: 'Till-01',
      status: 'active',
      permissions: ['sales', 'discounts', 'refunds', 'inventory', 'reports', 'users']
    }
  ];
}

function buildCookieOptions(req, maxAge) {
  const isHttps = Boolean(
    req.secure ||
    (req.headers['x-forwarded-proto'] && String(req.headers['x-forwarded-proto']).includes('https'))
  );
  const opts = {
    maxAge,
    httpOnly: true,
    path: '/',
    sameSite: isHttps ? 'none' : 'lax',
    secure: isHttps
  };
  if (isHttps) {
    opts.partitioned = true;
  }
  return opts;
}

/**
 * Authentication Routes
 * Handles user login, logout, safe operator listing, and session verification with brute-force defense
 */

router.get('/operators', (req, res) => {
  const orgId = req.orgId || 'default';
  const orgUsers = getOrgUsers(orgId);
  const rootUsers = getRootUsers();
  const merged = new Map();
  [...rootUsers, ...orgUsers].forEach(u => {
    if (u && u.username) {
      merged.set(String(u.username).toLowerCase(), {
        id: u.id,
        username: u.username,
        name: u.name || u.username,
        role: u.role || 'cashier',
        tillId: u.tillId || 'Till-01',
        status: u.status || 'active'
      });
    }
  });
  res.json({
    status: 'success',
    organizationId: orgId,
    operators: Array.from(merged.values())
  });
});

router.post('/login', authLimiter, (req, res) => {
  const { username, name, password, pin, tillId } = req.body || {};
  const rawId = username || name || '';
  const identifier = sanitizeString(String(rawId), 50).toLowerCase();
  const secret = (password !== undefined ? password : pin !== undefined ? pin : '').toString().trim();
  const requestedTill = tillId ? sanitizeString(String(tillId), 30) : '';
  const orgId = req.orgId || 'default';

  if (!identifier || !secret) {
    return res.status(400).json({
      error: 'Operator username and security PIN/password are required.'
    });
  }

  const orgUsers = getOrgUsers(orgId);
  const rootUsers = getRootUsers();

  const findByIdentifier = (list) => list.find(u => {
    const uName = (u.name || '').trim().toLowerCase();
    const uUsername = (u.username || '').trim().toLowerCase();
    const uEmail = (u.email || '').trim().toLowerCase();
    return uUsername === identifier || uName === identifier || (uEmail && uEmail === identifier);
  });

  let matchedInOrg = true;
  const orgCandidate = findByIdentifier(orgUsers);
  let matchedUser = (orgCandidate && verifyPinSecret(secret, orgCandidate)) ? orgCandidate : null;

  if (!matchedUser && !orgCandidate) {
    matchedInOrg = false;
    const rootCandidate = findByIdentifier(rootUsers);
    if (rootCandidate && verifyPinSecret(secret, rootCandidate)) {
      matchedUser = rootCandidate;
    }
  }

  if (!matchedUser) {
    return res.status(401).json({
      error: 'Invalid operator credentials. Please verify your username and password/PIN.'
    });
  }

  if (matchedUser.status === 'suspended') {
    return res.status(403).json({
      error: 'Account is currently suspended. Please contact the administrator.'
    });
  }

  // Migrate plaintext PIN to scrypt hash automatically and update last login timestamp
  if (!matchedUser.pinHash && matchedUser.pin) {
    matchedUser.pinHash = hashPinScrypt(secret);
    delete matchedUser.pin;
  }
  matchedUser.lastLogin = new Date().toISOString();
  if (requestedTill) {
    matchedUser.tillId = requestedTill;
  }

  try {
    if (matchedInOrg) {
      saveOrgUsers(orgId, orgUsers);
    } else {
      fs.promises.writeFile(usersFilePath, JSON.stringify(rootUsers, null, 2), 'utf8').catch(() => {});
    }
  } catch (e) {}

  const userPayload = {
    id: matchedUser.id,
    username: matchedUser.username,
    name: matchedUser.name,
    role: matchedUser.role,
    tillId: requestedTill || matchedUser.tillId || 'Till-01',
    organizationId: orgId,
    permissions: matchedUser.permissions || ['sales'],
    loginTime: matchedUser.lastLogin
  };

  const secureToken = generateSecureToken(userPayload);

  try {
    res.cookie('pos_auth_token', secureToken, buildCookieOptions(req, 24 * 60 * 60 * 1000));
  } catch (e) {}

  res.json({
    status: 'success',
    message: `Welcome, ${matchedUser.name}!`,
    user: userPayload,
    token: secureToken
  });
});

router.post('/logout', (req, res) => {
  try {
    res.cookie('pos_auth_token', '', buildCookieOptions(req, 0));
  } catch (e) {}

  res.json({
    status: 'success',
    message: 'Logged out successfully'
  });
});

router.get('/session', (req, res) => {
  const authHeader = req.headers.authorization;
  let token = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  } else if (req.cookies && req.cookies.pos_auth_token) {
    token = req.cookies.pos_auth_token;
  }

  if (token) {
    const verified = verifySecureToken(token);
    if (verified) {
      return res.json({
        status: 'active',
        authenticated: true,
        user: verified
      });
    }
  }

  res.json({
    status: 'active',
    authenticated: false
  });
});

module.exports = router;