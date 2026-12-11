const express = require('express');
const router = express.Router();
const { authLimiter, sanitizeString } = require('../middleware/security');
const { getOrgUsers, saveOrgUsers } = require('../services/tenant.service');

/**
 * Users Registry Routes — Multi-Tenant Scoped
 * Handles isolated staff, cashiers, roles, and PIN management per organization
 */

// GET all users for current organization
router.get('/', (req, res) => {
  const orgId = req.orgId || 'default';
  const users = getOrgUsers(orgId);
  res.json({
    status: 'success',
    organizationId: orgId,
    total: users.length,
    users
  });
});

// POST new user registration
router.post('/', (req, res) => {
  const orgId = req.orgId || 'default';
  const { username, name, role, pin, tillId, status, phone, email, permissions } = req.body;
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
  const cleanPin = pin ? sanitizeString(String(pin), 30) : '1234';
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
    pin: cleanPin,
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
      user: newUser
    });
  } else {
    res.status(500).json({ error: 'Failed to save new user to database.' });
  }
});

// PUT update user
router.put('/:id', (req, res) => {
  const orgId = req.orgId || 'default';
  const users = getOrgUsers(orgId);
  const userIdx = users.findIndex(u => u.id === req.params.id || u.username.toLowerCase() === req.params.id.toLowerCase());

  if (userIdx === -1) {
    return res.status(404).json({ error: 'User not found in this organization.' });
  }

  const target = users[userIdx];
  const { name, role, pin, tillId, status, phone, email, permissions } = req.body;

  if (name) target.name = sanitizeString(name, 100);
  if (role && ['admin', 'manager', 'cashier', 'accountant', 'inventory'].includes(role)) target.role = role;
  if (pin) target.pin = sanitizeString(String(pin), 30);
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
      user: target
    });
  } else {
    res.status(500).json({ error: 'Failed to update user in database.' });
  }
});

// DELETE user
router.delete('/:id', (req, res) => {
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

// POST verify operator PIN for till switch
router.post('/auth/pin', authLimiter, (req, res) => {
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
    const pinOk = String(u.pin !== undefined ? u.pin : (u.password !== undefined ? u.password : '')).trim() === cleanPin;
    return (idOk || unameOk) && pinOk;
  });

  if (!matched) {
    return res.status(401).json({ authenticated: false, error: 'Incorrect PIN.' });
  }
  if (matched.status === 'suspended') {
    return res.status(403).json({ authenticated: false, error: 'Account is suspended.' });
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
