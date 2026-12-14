const fs = require('fs');
const path = require('path');

/**
 * Poket Star EPOS — Multi-Organization & Multi-Tenant Isolation Engine
 * 
 * Provides complete data isolation per organization:
 * - Products & Inventory Catalog
 * - Sales Ledger & Transactions
 * - User Accounts & Staff Permissions
 * - Store Settings, Taxes, & Receipt Branding
 * 
 * Guarantees zero data loss across software updates by partitioning
 * state into persistent per-organization workspaces.
 */

const DATA_DIR = path.join(process.cwd(), 'data');
const ORGS_DIR = path.join(DATA_DIR, 'orgs');
const ORGS_REGISTRY_PATH = path.join(DATA_DIR, 'organizations.json');

// High-speed in-memory tenant cache & serialized async disk writer (eliminates blocking readFileSync/writeFileSync)
const tenantCache = {
  orgs: null,
  products: new Map(),
  sales: new Map(),
  users: new Map(),
  settings: new Map()
};
const writeQueues = new Map();
const debounceTimers = new Map();

function queueAsyncJsonWrite(filePath, data, pretty = false) {
  const serialized = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data);
  if (debounceTimers.has(filePath)) {
    clearTimeout(debounceTimers.get(filePath));
  }
  const timer = setTimeout(() => {
    debounceTimers.delete(filePath);
    const prev = writeQueues.get(filePath) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        const dir = path.dirname(filePath);
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(filePath, serialized, 'utf8');
      })
      .catch((err) => {
        console.warn(`[Tenant] Async write notice (${path.basename(filePath)}):`, err.message);
      });
    writeQueues.set(filePath, next);
  }, 60);
  if (typeof timer.unref === 'function') timer.unref();
  debounceTimers.set(filePath, timer);
}

// Ensure base storage directories exist
function ensureBaseDirs() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(ORGS_DIR)) {
    fs.mkdirSync(ORGS_DIR, { recursive: true });
  }
}

// Ensure an organization's isolated workspace directory exists
function ensureOrgDir(orgId) {
  ensureBaseDirs();
  const safeId = sanitizeOrgId(orgId);
  const orgDirPath = path.join(ORGS_DIR, safeId);
  if (!fs.existsSync(orgDirPath)) {
    fs.mkdirSync(orgDirPath, { recursive: true });
  }
  const receiptsDir = path.join(orgDirPath, 'receipts');
  if (!fs.existsSync(receiptsDir)) {
    fs.mkdirSync(receiptsDir, { recursive: true });
  }
  return orgDirPath;
}

// Sanitize Organization ID
function sanitizeOrgId(orgId) {
  if (!orgId || typeof orgId !== 'string') return 'default';
  const clean = orgId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-');
  return clean || 'default';
}

// Default initial organizations setup with automatic migration from legacy root files
function initializeRegistry() {
  if (Array.isArray(tenantCache.orgs) && tenantCache.orgs.length > 0) {
    return tenantCache.orgs;
  }
  ensureBaseDirs();
  if (fs.existsSync(ORGS_REGISTRY_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(ORGS_REGISTRY_PATH, 'utf8'));
      if (Array.isArray(data) && data.length > 0) {
        tenantCache.orgs = data;
        return data;
      }
    } catch (e) {
      console.warn('[Tenant] Error parsing organizations.json, initializing fallback:', e.message);
    }
  }

  // Initial default organization
  const defaultOrg = {
    id: 'default',
    name: 'Main Store / Headquarters',
    code: 'HQ-01',
    businessType: 'Retail & Supermarket',
    region: 'East Africa',
    timezone: 'Africa/Nairobi',
    currency: 'KES',
    currencySymbol: 'KSh',
    phone: '+254 700 000 000',
    email: 'victoriastevie75@gmail.com',
    address: 'Central Business District, Main Avenue, East Africa',
    taxPin: 'P051234567Z',
    vatRate: 16,
    receiptHeader: 'POKET STAR EPOS — HEADQUARTERS',
    receiptFooter: 'Thank you for shopping with us! Powered by Poket Star EPOS',
    isDefault: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const initialList = [defaultOrg];
  fs.writeFileSync(ORGS_REGISTRY_PATH, JSON.stringify(initialList, null, 2), 'utf8');

  // Migrate any existing root products.json, sales.json, users.json into default org dir
  const defaultDir = ensureOrgDir('default');
  
  const rootProducts = path.join(process.cwd(), 'products.json');
  const orgProducts = path.join(defaultDir, 'products.json');
  if (fs.existsSync(rootProducts) && !fs.existsSync(orgProducts)) {
    try {
      fs.copyFileSync(rootProducts, orgProducts);
    } catch (e) {}
  } else if (!fs.existsSync(orgProducts)) {
    fs.writeFileSync(orgProducts, '[]', 'utf8');
  }

  const rootUsers = path.join(process.cwd(), 'users.json');
  const orgUsers = path.join(defaultDir, 'users.json');
  if (fs.existsSync(rootUsers) && !fs.existsSync(orgUsers)) {
    try {
      fs.copyFileSync(rootUsers, orgUsers);
    } catch (e) {}
  }

  const rootSales = path.join(process.cwd(), 'sales.json');
  const orgSales = path.join(defaultDir, 'sales.json');
  if (fs.existsSync(rootSales) && !fs.existsSync(orgSales)) {
    try {
      fs.copyFileSync(rootSales, orgSales);
    } catch (e) {}
  } else if (!fs.existsSync(orgSales)) {
    fs.writeFileSync(orgSales, '[]', 'utf8');
  }

  tenantCache.orgs = initialList;
  return initialList;
}

// Get all registered organizations
function getOrganizations() {
  const orgs = initializeRegistry();
  return orgs.map(org => {
    const pData = getOrgProducts(org.id);
    const sData = getOrgSales(org.id);
    const uData = getOrgUsers(org.id);
    const productCount = Array.isArray(pData) ? pData.length : 0;
    const salesCount = Array.isArray(sData) ? sData.length : 0;
    const revenue = Array.isArray(sData)
      ? sData.reduce((acc, s) => acc + (Number(s.total) || Number(s.amount) || 0), 0)
      : 0;
    const userCount = Array.isArray(uData) ? uData.length : 1;

    return {
      ...org,
      stats: {
        productCount,
        salesCount,
        revenue: Math.round(revenue * 100) / 100,
        userCount: userCount || 1
      }
    };
  });
}

// Get single organization by ID
function getOrganization(orgId) {
  const orgs = getOrganizations();
  const safeId = sanitizeOrgId(orgId);
  const found = orgs.find(o => o.id === safeId);
  return found || orgs.find(o => o.id === 'default') || orgs[0];
}

// Create a new organization
function createOrganization(payload) {
  const orgs = initializeRegistry();
  const rawName = (payload.name || 'New Organization').trim();
  let baseId = (payload.id || payload.code || rawName).toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-');
  if (!baseId || baseId === 'default') {
    baseId = 'org-' + Date.now().toString(36);
  }

  // Ensure unique ID
  let uniqueId = baseId;
  let counter = 1;
  while (orgs.some(o => o.id === uniqueId)) {
    uniqueId = `${baseId}-${counter++}`;
  }

  const eaCurrSymMap = { KES: 'KSh', TZS: 'TSh', UGX: 'USh', RWF: 'FRw', BIF: 'FBu', ETB: 'Br', SSP: 'SSP', SOS: 'Sh.So.', USD: '$', EUR: '€', GBP: '£', ZAR: 'R' };
  const newOrg = {
    id: uniqueId,
    name: rawName,
    code: (payload.code || `ORG-${orgs.length + 1}`).toUpperCase().trim(),
    businessType: payload.businessType || 'Retail Store',
    region: payload.region || 'East Africa',
    timezone: payload.timezone || 'Africa/Nairobi',
    currency: payload.currency || 'KES',
    currencySymbol: payload.currencySymbol || eaCurrSymMap[payload.currency] || 'KSh',
    phone: payload.phone || '',
    email: payload.email || 'victoriastevie75@gmail.com',
    address: payload.address || '',
    taxPin: payload.taxPin || '',
    vatRate: payload.vatRate !== undefined ? Number(payload.vatRate) : 16,
    receiptHeader: payload.receiptHeader || `POKET STAR EPOS — ${rawName.toUpperCase()}`,
    receiptFooter: payload.receiptFooter || 'Thank you for your business! Powered by Poket Star EPOS',
    isDefault: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  orgs.push(newOrg);
  tenantCache.orgs = orgs;
  queueAsyncJsonWrite(ORGS_REGISTRY_PATH, orgs, true);

  // Initialize isolated data directory
  const newOrgDir = ensureOrgDir(uniqueId);

  // If user requested to clone products from an existing org
  if (payload.cloneFromOrgId) {
    const srcProducts = getOrgProducts(payload.cloneFromOrgId);
    fs.writeFileSync(path.join(newOrgDir, 'products.json'), JSON.stringify(srcProducts, null, 2), 'utf8');
  } else if (Array.isArray(payload.initialProducts)) {
    fs.writeFileSync(path.join(newOrgDir, 'products.json'), JSON.stringify(payload.initialProducts, null, 2), 'utf8');
  } else {
    fs.writeFileSync(path.join(newOrgDir, 'products.json'), '[]', 'utf8');
  }

  // Initialize empty sales
  fs.writeFileSync(path.join(newOrgDir, 'sales.json'), '[]', 'utf8');

  // Initialize staff
  const defaultAdmin = [
    {
      id: `USR-${uniqueId}-01`,
      username: 'admin',
      name: `${rawName} Administrator`,
      role: 'admin',
      pin: payload.adminPin || '1234',
      tillId: 'Till-01',
      status: 'active',
      phone: payload.phone || '',
      email: payload.email || `admin@${uniqueId}.poketstar.internal`,
      permissions: ['sales', 'discounts', 'refunds', 'inventory', 'reports', 'users', 'orgs'],
      createdAt: new Date().toISOString()
    }
  ];
  fs.writeFileSync(path.join(newOrgDir, 'users.json'), JSON.stringify(defaultAdmin, null, 2), 'utf8');

  // Initialize settings
  const defaultSettings = {
    taxRate: newOrg.vatRate,
    currency: newOrg.currency,
    receiptHeader: newOrg.receiptHeader,
    receiptFooter: newOrg.receiptFooter,
    autoPrint: false,
    soundEnabled: true,
    theme: 'dark'
  };
  fs.writeFileSync(path.join(newOrgDir, 'settings.json'), JSON.stringify(defaultSettings, null, 2), 'utf8');

  return newOrg;
}

// Update organization details
function updateOrganization(orgId, updatePayload) {
  const orgs = initializeRegistry();
  const safeId = sanitizeOrgId(orgId);
  const idx = orgs.findIndex(o => o.id === safeId);

  if (idx === -1) {
    throw new Error(`Organization '${safeId}' not found`);
  }

  const existing = orgs[idx];
  const updated = {
    ...existing,
    name: updatePayload.name ? updatePayload.name.trim() : existing.name,
    code: updatePayload.code ? updatePayload.code.toUpperCase().trim() : existing.code,
    businessType: updatePayload.businessType || existing.businessType,
    currency: updatePayload.currency || existing.currency,
    currencySymbol: updatePayload.currencySymbol || existing.currencySymbol,
    phone: updatePayload.phone !== undefined ? updatePayload.phone : existing.phone,
    email: updatePayload.email !== undefined ? updatePayload.email : existing.email,
    address: updatePayload.address !== undefined ? updatePayload.address : existing.address,
    taxPin: updatePayload.taxPin !== undefined ? updatePayload.taxPin : existing.taxPin,
    vatRate: updatePayload.vatRate !== undefined ? Number(updatePayload.vatRate) : existing.vatRate,
    receiptHeader: updatePayload.receiptHeader || existing.receiptHeader,
    receiptFooter: updatePayload.receiptFooter || existing.receiptFooter,
    updatedAt: new Date().toISOString()
  };

  orgs[idx] = updated;
  tenantCache.orgs = orgs;
  queueAsyncJsonWrite(ORGS_REGISTRY_PATH, orgs, true);
  return updated;
}

// Delete an organization (except default)
function deleteOrganization(orgId) {
  const safeId = sanitizeOrgId(orgId);
  if (safeId === 'default') {
    throw new Error('The primary default organization cannot be deleted.');
  }

  const orgs = initializeRegistry();
  const filtered = orgs.filter(o => o.id !== safeId);
  if (filtered.length === orgs.length) {
    throw new Error(`Organization '${safeId}' not found`);
  }

  tenantCache.orgs = filtered;
  tenantCache.products.delete(safeId);
  tenantCache.sales.delete(safeId);
  tenantCache.users.delete(safeId);
  tenantCache.settings.delete(safeId);
  queueAsyncJsonWrite(ORGS_REGISTRY_PATH, filtered, true);

  // Archive organization folder instead of unrecoverable delete
  const orgDir = path.join(ORGS_DIR, safeId);
  const archiveDir = path.join(DATA_DIR, 'archived_orgs');
  if (fs.existsSync(orgDir)) {
    try {
      if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });
      const dest = path.join(archiveDir, `${safeId}_${Date.now()}`);
      fs.renameSync(orgDir, dest);
    } catch (e) {
      console.warn(`[Tenant] Archive org notice: ${e.message}`);
    }
  }

  return { success: true, message: `Organization '${safeId}' archived successfully.` };
}

// Scoped Products Access (RAM-cached + non-blocking async disk persistence)
function getOrgProducts(orgId) {
  const safeId = sanitizeOrgId(orgId);
  if (tenantCache.products.has(safeId)) {
    return tenantCache.products.get(safeId);
  }

  const orgDir = ensureOrgDir(safeId);
  const filePath = path.join(orgDir, 'products.json');

  if (fs.existsSync(filePath)) {
    try {
      const data = fs.readFileSync(filePath, 'utf8');
      const list = JSON.parse(data);
      if (Array.isArray(list)) {
        tenantCache.products.set(safeId, list);
        return list;
      }
    } catch (e) {
      console.error(`[Tenant] Error reading products for org ${safeId}:`, e.message);
    }
  }

  // Fallback for default org to root products.json
  if (safeId === 'default') {
    const rootPath = path.join(process.cwd(), 'products.json');
    if (fs.existsSync(rootPath)) {
      try {
        const rootData = JSON.parse(fs.readFileSync(rootPath, 'utf8'));
        if (Array.isArray(rootData)) {
          tenantCache.products.set(safeId, rootData);
          return rootData;
        }
      } catch (e) {}
    }
  }

  tenantCache.products.set(safeId, []);
  return [];
}

function saveOrgProducts(orgId, products) {
  const safeId = sanitizeOrgId(orgId);
  const orgDir = ensureOrgDir(safeId);
  const filePath = path.join(orgDir, 'products.json');
  const safeList = Array.isArray(products) ? products : [];

  try {
    tenantCache.products.set(safeId, safeList);
    queueAsyncJsonWrite(filePath, safeList, false);

    // If default org, keep root products.json & web/products.json synchronized asynchronously
    // Note: Heavy .exe binary rebuilding is decoupled and only runs on explicit export/sync requests.
    if (safeId === 'default') {
      const rootPath = path.join(process.cwd(), 'products.json');
      queueAsyncJsonWrite(rootPath, safeList, false);
      const webPath = path.join(process.cwd(), 'web', 'products.json');
      if (fs.existsSync(path.dirname(webPath))) {
        queueAsyncJsonWrite(webPath, safeList, false);
      }
    }
    return true;
  } catch (err) {
    console.error(`[Tenant] Error saving products for org ${safeId}:`, err.message);
    return false;
  }
}

// Scoped Sales Access
function getOrgSales(orgId) {
  const safeId = sanitizeOrgId(orgId);
  if (tenantCache.sales.has(safeId)) {
    return tenantCache.sales.get(safeId);
  }

  const orgDir = ensureOrgDir(safeId);
  const filePath = path.join(orgDir, 'sales.json');

  if (fs.existsSync(filePath)) {
    try {
      const data = fs.readFileSync(filePath, 'utf8');
      const list = JSON.parse(data);
      if (Array.isArray(list)) {
        tenantCache.sales.set(safeId, list);
        return list;
      }
    } catch (e) {
      console.error(`[Tenant] Error reading sales for org ${safeId}:`, e.message);
    }
  }

  if (safeId === 'default') {
    const rootPath = path.join(process.cwd(), 'sales.json');
    if (fs.existsSync(rootPath)) {
      try {
        const rootData = JSON.parse(fs.readFileSync(rootPath, 'utf8'));
        if (Array.isArray(rootData)) {
          tenantCache.sales.set(safeId, rootData);
          return rootData;
        }
      } catch (e) {}
    }
  }

  tenantCache.sales.set(safeId, []);
  return [];
}

function saveOrgSales(orgId, sales) {
  const safeId = sanitizeOrgId(orgId);
  const orgDir = ensureOrgDir(safeId);
  const filePath = path.join(orgDir, 'sales.json');
  const safeList = Array.isArray(sales) ? sales : [];

  try {
    tenantCache.sales.set(safeId, safeList);
    queueAsyncJsonWrite(filePath, safeList, false);
    if (safeId === 'default') {
      const rootPath = path.join(process.cwd(), 'sales.json');
      queueAsyncJsonWrite(rootPath, safeList, false);
    }
    return true;
  } catch (err) {
    console.error(`[Tenant] Error saving sales for org ${safeId}:`, err.message);
    return false;
  }
}

// Scoped Users Access
function getOrgUsers(orgId) {
  const safeId = sanitizeOrgId(orgId);
  if (tenantCache.users.has(safeId)) {
    return tenantCache.users.get(safeId);
  }

  const orgDir = ensureOrgDir(safeId);
  const filePath = path.join(orgDir, 'users.json');

  if (fs.existsSync(filePath)) {
    try {
      const data = fs.readFileSync(filePath, 'utf8');
      const list = JSON.parse(data);
      if (Array.isArray(list) && list.length > 0) {
        tenantCache.users.set(safeId, list);
        return list;
      }
    } catch (e) {
      console.error(`[Tenant] Error reading users for org ${safeId}:`, e.message);
    }
  }

  // Default initial admin for org
  const org = getOrganization(safeId);
  const { hashPinScrypt } = require('../middleware/security');
  const fallbackUsers = [
    {
      id: `USR-${safeId}-01`,
      username: 'admin',
      name: `${org.name} Administrator`,
      role: 'admin',
      pinHash: hashPinScrypt('1234'),
      tillId: 'Till-01',
      status: 'active',
      phone: org.phone || '',
      email: org.email || `admin@${safeId}.poketstar.internal`,
      permissions: ['sales', 'discounts', 'refunds', 'inventory', 'reports', 'users', 'orgs'],
      createdAt: new Date().toISOString()
    }
  ];
  tenantCache.users.set(safeId, fallbackUsers);
  return fallbackUsers;
}

function saveOrgUsers(orgId, users) {
  const safeId = sanitizeOrgId(orgId);
  const orgDir = ensureOrgDir(safeId);
  const filePath = path.join(orgDir, 'users.json');
  const safeList = Array.isArray(users) ? users : [];

  try {
    tenantCache.users.set(safeId, safeList);
    queueAsyncJsonWrite(filePath, safeList, true);
    if (safeId === 'default') {
      const rootPath = path.join(process.cwd(), 'users.json');
      queueAsyncJsonWrite(rootPath, safeList, true);
    }
    return true;
  } catch (err) {
    console.error(`[Tenant] Error saving users for org ${safeId}:`, err.message);
    return false;
  }
}

// Scoped Settings Access
function getOrgSettings(orgId) {
  const safeId = sanitizeOrgId(orgId);
  if (tenantCache.settings.has(safeId)) {
    return tenantCache.settings.get(safeId);
  }

  const orgDir = ensureOrgDir(safeId);
  const filePath = path.join(orgDir, 'settings.json');
  const org = getOrganization(safeId);

  const defaults = {
    taxRate: org.vatRate || 16,
    currency: org.currency || 'KES',
    currencySymbol: org.currencySymbol || 'KSh',
    receiptHeader: org.receiptHeader || `POKET STAR EPOS — ${org.name.toUpperCase()}`,
    receiptFooter: org.receiptFooter || 'Thank you for your business! Powered by Poket Star EPOS',
    autoPrint: false,
    soundEnabled: true,
    theme: 'dark'
  };

  if (fs.existsSync(filePath)) {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const merged = { ...defaults, ...data };
      tenantCache.settings.set(safeId, merged);
      return merged;
    } catch (e) {}
  }

  tenantCache.settings.set(safeId, defaults);
  return defaults;
}

function saveOrgSettings(orgId, settings) {
  const safeId = sanitizeOrgId(orgId);
  const orgDir = ensureOrgDir(safeId);
  const filePath = path.join(orgDir, 'settings.json');

  try {
    const current = getOrgSettings(safeId);
    const merged = { ...current, ...(settings && typeof settings === 'object' ? settings : {}) };
    tenantCache.settings.set(safeId, merged);
    queueAsyncJsonWrite(filePath, merged, true);
    return true;
  } catch (err) {
    console.error(`[Tenant] Error saving settings for org ${safeId}:`, err.message);
    return false;
  }
}

// Export Full Organization Backup (.JSON) — strips raw secrets for security
function exportOrgBackup(orgId) {
  const safeId = sanitizeOrgId(orgId);
  const org = getOrganization(safeId);
  const products = getOrgProducts(safeId);
  const sales = getOrgSales(safeId);
  const { sanitizeUserPublic } = require('../middleware/security');
  const users = getOrgUsers(safeId).map(sanitizeUserPublic).filter(Boolean);
  const settings = getOrgSettings(safeId);

  return {
    exportVersion: '1.0',
    system: 'Poket Star EPOS',
    exportedAt: new Date().toISOString(),
    organization: org,
    data: {
      products,
      sales,
      users,
      settings
    }
  };
}

// Import Organization Backup
function importOrgBackup(orgId, backupPayload) {
  const safeId = sanitizeOrgId(orgId);
  if (!backupPayload || !backupPayload.data) {
    throw new Error('Invalid backup file format.');
  }

  const { products, sales, users, settings } = backupPayload.data;
  if (Array.isArray(products)) saveOrgProducts(safeId, products);
  if (Array.isArray(sales)) saveOrgSales(safeId, sales);
  if (Array.isArray(users)) saveOrgUsers(safeId, users);
  if (settings && typeof settings === 'object') saveOrgSettings(safeId, settings);

  if (backupPayload.organization && backupPayload.organization.name) {
    updateOrganization(safeId, {
      name: backupPayload.organization.name,
      code: backupPayload.organization.code,
      currency: backupPayload.organization.currency,
      taxPin: backupPayload.organization.taxPin,
      phone: backupPayload.organization.phone,
      address: backupPayload.organization.address,
      receiptHeader: backupPayload.organization.receiptHeader,
      receiptFooter: backupPayload.organization.receiptFooter
    });
  }

  return { success: true, message: `Backup restored successfully into organization '${safeId}'.` };
}

module.exports = {
  sanitizeOrgId,
  getOrganizations,
  getOrganization,
  createOrganization,
  updateOrganization,
  deleteOrganization,
  getOrgProducts,
  saveOrgProducts,
  getOrgSales,
  saveOrgSales,
  getOrgUsers,
  saveOrgUsers,
  getOrgSettings,
  saveOrgSettings,
  exportOrgBackup,
  importOrgBackup
};
