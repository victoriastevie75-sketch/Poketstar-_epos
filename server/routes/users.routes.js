const express = require('express');
const router = express.Router();
const {
  authLimiter,
  sanitizeString,
  requireAuth,
  requireAdmin,
  hashPinScrypt,
  verifyPinSecret,
  sanitizeUserPublic
} = require('../middleware/security');
const { getOrgUsers, saveOrgUsers } = require('../services/tenant.service');

/**
 * Users Registry Routes — Multi-Tenant Scoped
 * Handles isolated staff, cashiers, roles, and PIN management per organization
 */

// GET all users for current organization (Admin only; strips PINs/hashes)
router.get('/', requireAuth, requireAdmin, (req, res) => {
  const orgId = req.orgId || 'default';
  const users = getOrgUsers(orgId).map(sanitizeUserPublic);
  res.json({
    status: 'success',
    organizationId: orgId,
    total: users.length,
    users
  });
});

// POST new user registration (Admin only; hashes PIN with scrypt)
router.post('/', requireAuth, requireAdmin, (req, res) => {
  const orgId = req.orgId || 'default';
  const { username, name, role, pin, tillId, status, phone, email, permissions } = req.body || {};
  const cleanUsername = sanitizeString(username || '', 50).toLowerCase();
  const cleanName = sanitizeString(name || '', 100);

  if (!cleanUsername || !cleanName) {
    return res.status(400).json({ error: 'Username and Full Name are required.' });
  }

  const users = getOrgUsers(orgId);
  const existing = users.find(u => u.username.toLowerCase() === cleanUsername);
  if (existing) {
    return res.status(409).json({ error: `Username "${cleanUsername}" already exists in this organization.` });
  }

  const cleanRole = ['admin', 'manager', 'cashier', 'accountant', 'inventory'].includes(role) ? role : 'cashier';
  const rawPin = pin ? sanitizeString(String(pin), 30) : '1234';
  const cleanTillId = sanitizeString(tillId || 'Till-01', 30);
  const cleanStatus = status === 'suspended' ? 'suspended' : 'active';
  const cleanPhone = sanitizeString(phone || '', 30);
  const cleanEmail = sanitizeString(email || '', 100);

  const cleanPermissions = Array.isArray(permissions)
    ? permissions.map(p => sanitizeString(String(p), 30)).filter(Boolean)
    : ['sales'];

  const requestedId = sanitizeString(String(req.body.id || ''), 64).replace(/[^a-zA-Z0-9_\-]/g, '');
  const resolvedId = (requestedId && !users.some(u => u.id === requestedId))
    ? requestedId
    : `USR-${orgId}-${Date.now().toString().slice(-6)}`;

  const newUser = {
    id: resolvedId,
    username: cleanUsername,
    name: cleanName,
    role: cleanRole,
    pinHash: hashPinScrypt(rawPin),
    tillId: cleanTillId,
    status: cleanStatus,
    phone: cleanPhone,
    email: cleanEmail,
    permissions: cleanPermissions,
    createdAt: new Date().toISOString()
  };

  users.push(newUser);
  if (saveOrgUsers(orgId, users)) {
    res.status(201).json({
      status: 'success',
      organizationId: orgId,
      message: `User ${cleanName} (${cleanRole}) created successfully.`,
      user: sanitizeUserPublic(newUser)
    });
  } else {
    res.status(500).json({ error: 'Failed to save new user to database.' });
  }
});

// PUT update user (Admin only)
router.put('/:id', requireAuth, requireAdmin, (req, res) => {
  const orgId = req.orgId || 'default';
  const users = getOrgUsers(orgId);
  const userIdx = users.findIndex(u => u.id === req.params.id || u.username.toLowerCase() === req.params.id.toLowerCase());

  if (userIdx === -1) {
    return res.status(404).json({ error: 'User not found in this organization.' });
  }

  const target = users[userIdx];
  const { name, role, pin, tillId, status, phone, email, permissions } = req.body || {};

  if (name) target.name = sanitizeString(name, 100);
  if (role && ['admin', 'manager', 'cashier', 'accountant', 'inventory'].includes(role)) target.role = role;
  if (pin) {
    target.pinHash = hashPinScrypt(sanitizeString(String(pin), 30));
    delete target.pin;
  }
  if (tillId) target.tillId = sanitizeString(tillId, 30);
  if (status && ['active', 'suspended'].includes(status)) target.status = status;
  if (phone !== undefined) target.phone = sanitizeString(phone, 30);
  if (email !== undefined) target.email = sanitizeString(email, 100);
  if (Array.isArray(permissions)) target.permissions = permissions.map(p => sanitizeString(String(p), 30)).filter(Boolean);
  target.updatedAt = new Date().toISOString();

  users[userIdx] = target;
  if (saveOrgUsers(orgId, users)) {
    res.json({
      status: 'success',
      organizationId: orgId,
      message: `User ${target.name} updated successfully.`,
      user: sanitizeUserPublic(target)
    });
  } else {
    res.status(500).json({ error: 'Failed to update user in database.' });
  }
});

// DELETE user (Admin only)
router.delete('/:id', requireAuth, requireAdmin, (req, res) => {
  const orgId = req.orgId || 'default';
  const users = getOrgUsers(orgId);
  const userIdx = users.findIndex(u => u.id === req.params.id || u.username.toLowerCase() === req.params.id.toLowerCase());

  if (userIdx === -1) {
    return res.status(404).json({ error: 'User not found.' });
  }

  const target = users[userIdx];
  if (target.username.toLowerCase() === 'admin' && users.filter(u => u.role === 'admin').length <= 1) {
    return res.status(400).json({ error: 'Cannot delete the only administrative account in this organization.' });
  }

  users.splice(userIdx, 1);
  if (saveOrgUsers(orgId, users)) {
    res.json({
      status: 'success',
      organizationId: orgId,
      message: `User ${target.name} removed successfully.`
    });
  } else {
    res.status(500).json({ error: 'Failed to remove user from database.' });
  }
});

// POST verify operator PIN for till switch (requires signed-in session)
router.post('/auth/pin', requireAuth, authLimiter, (req, res) => {
  const orgId = req.orgId || 'default';
  const { userId, username, pin } = req.body || {};
  const cleanId = sanitizeString(String(userId || ''), 60);
  const cleanUsername = sanitizeString(String(username || ''), 60).toLowerCase();
  const cleanPin = String(pin !== undefined ? pin : '').trim();

  if ((!cleanId && !cleanUsername) || !cleanPin) {
    return res.status(400).json({ authenticated: false, error: 'Operator ID and PIN are required.' });
  }

  const users = getOrgUsers(orgId);
  const matched = users.find(u => {
    const idOk = cleanId && (u.id === cleanId || String(u.username || '').toLowerCase() === cleanId.toLowerCase());
    const unameOk = cleanUsername && String(u.username || '').toLowerCase() === cleanUsername;
    return (idOk || unameOk) && verifyPinSecret(cleanPin, u);
  });

  if (!matched) {
    return res.status(401).json({ authenticated: false, error: 'Incorrect PIN.' });
  }
  if (matched.status === 'suspended') {
    return res.status(403).json({ authenticated: false, error: 'Account is suspended.' });
  }

  if (!matched.pinHash && matched.pin) {
    matched.pinHash = hashPinScrypt(cleanPin);
    delete matched.pin;
  }
  matched.lastLogin = new Date().toISOString();
  try {
    saveOrgUsers(orgId, users);
  } catch (e) {}

  res.json({
    authenticated: true,
    user: {
      id: matched.id,
      username: matched.username,
      name: matched.name,
      role: matched.role,
      tillId: matched.tillId || 'Till-01',
      permissions: matched.permissions || ['sales']
    }
  });
});

module.exports = router;
