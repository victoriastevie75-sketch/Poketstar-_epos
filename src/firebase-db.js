/**
 * Poket Star POS — Firebase Firestore Database Engine
 * Zero-build Web Modular SDK (v11.4.0) with strict schema validation,
 * bounded queries, and canonical FirestoreErrorInfo handling.
 */

import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  serverTimestamp,
  getCountFromServer
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
});

let firebaseApp = null;
let auth = null;
let db = null;
let googleProvider = null;
let firebaseConfig = null;
let authReady = false;
let currentFirebaseUser = null;
let connectionStatus = 'initializing';
let lastDbError = null;
let initPromise = null;
const ensuredOrgIds = new Set();
const knownExistingPaths = new Set();

async function ensureOrgIfNeeded(orgId) {
  const safeOrgId = sanitizeDocId(orgId || 'default', 'org');
  if (ensuredOrgIds.has(safeOrgId)) return safeOrgId;
  const orgObj =
    (Array.isArray(window.organizationsList) && window.organizationsList.find((o) => o.id === safeOrgId)) ||
    window.currentOrg || {
      id: safeOrgId,
      name: 'Main Store / Headquarters',
      code: 'HQ-01'
    };
  await ensureOrganizationDoc({ ...orgObj, id: safeOrgId });
  ensuredOrgIds.add(safeOrgId);
  return safeOrgId;
}

function sanitizeDocId(raw, prefix = 'DOC') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 128);
  if (cleaned && /^[a-zA-Z0-9_\-]+$/.test(cleaned)) {
    return cleaned;
  }
  return `${prefix}-${Date.now()}`;
}

function clampStr(val, maxLen, fallback = '') {
  const str = (val === undefined || val === null) ? fallback : String(val);
  return str.trim().slice(0, maxLen);
}

function safeNum(val, fallback = 0, min = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, n);
}

async function sha256Hex(text) {
  try {
    const enc = new TextEncoder().encode(String(text || ''));
    const digest = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 128);
  } catch (e) {
    return '';
  }
}

export function handleFirestoreError(error, operationType, path) {
  const u = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: u?.uid || null,
      email: u?.email || null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId || null,
      providerInfo: (u?.providerData || []).map((p) => ({
        providerId: p.providerId || null,
        email: p.email || null
      }))
    },
    operationType,
    path: path || null
  };
  lastDbError = errInfo;
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  notifyUiUpdate();
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  if (!db) return false;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    connectionStatus = 'connected';
    return true;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      connectionStatus = 'offline';
      console.error('Please check your Firebase configuration (client is offline).');
    } else {
      connectionStatus = 'connected';
    }
    return false;
  }
}

function notifyUiUpdate() {
  if (typeof window.onCloudDatabaseStateChanged === 'function') {
    try {
      window.onCloudDatabaseStateChanged(getCloudStatus());
    } catch (e) {}
  }
}

export function getCloudStatus() {
  return {
    initialized: Boolean(db),
    authReady,
    connected: connectionStatus === 'connected',
    connectionStatus,
    signedIn: Boolean(currentFirebaseUser && currentFirebaseUser.emailVerified),
    projectId: firebaseConfig?.projectId || null,
    databaseId: firebaseConfig?.firestoreDatabaseId || null,
    user: currentFirebaseUser
      ? {
          uid: currentFirebaseUser.uid,
          email: currentFirebaseUser.email,
          displayName: currentFirebaseUser.displayName,
          emailVerified: currentFirebaseUser.emailVerified
        }
      : null,
    lastError: lastDbError
  };
}

export async function initFirebaseDatabase() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      if (typeof window === 'undefined' || !window.location.protocol.startsWith('http')) {
        connectionStatus = 'local-only';
        authReady = true;
        notifyUiUpdate();
        return false;
      }

      const res = await fetch('/firebase-applet-config.json', { cache: 'no-store' });
      if (!res.ok) {
        connectionStatus = 'unconfigured';
        authReady = true;
        notifyUiUpdate();
        return false;
      }
      firebaseConfig = await res.json();
      if (!firebaseConfig || !firebaseConfig.projectId || !firebaseConfig.firestoreDatabaseId) {
        connectionStatus = 'unconfigured';
        authReady = true;
        notifyUiUpdate();
        return false;
      }

      firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
      auth = getAuth(firebaseApp);
      db = getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
      googleProvider = new GoogleAuthProvider();
      googleProvider.setCustomParameters({ prompt: 'select_account' });

      await testConnection();

      onAuthStateChanged(auth, async (user) => {
        currentFirebaseUser = user || null;
        authReady = true;
        notifyUiUpdate();
        if (user && user.emailVerified) {
          try {
            await ensureUserProfileDocs(user);
            await hydrateFromCloudDatabase(window.currentOrgId || 'default');
          } catch (err) {
            console.warn('[CloudDB] Post-auth sync notice:', err.message);
          }
        }
      });

      return true;
    } catch (err) {
      connectionStatus = 'error';
      authReady = true;
      console.warn('[CloudDB] Initialization notice:', err.message);
      notifyUiUpdate();
      return false;
    }
  })();
  return initPromise;
}

function requireVerifiedAuth() {
  if (!db || !auth || !authReady) return null;
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;
  return user;
}

export async function connectCloudDatabase() {
  await initFirebaseDatabase();
  if (!auth || !googleProvider) {
    throw new Error('Firebase configuration is not available in this environment.');
  }
  const result = await signInWithPopup(auth, googleProvider);
  currentFirebaseUser = result.user;
  authReady = true;
  if (result.user && result.user.emailVerified) {
    await ensureUserProfileDocs(result.user);
    await ensureOrganizationDoc(window.currentOrg || { id: window.currentOrgId || 'default', name: 'Main Store / Headquarters', code: 'HQ-01' });
    await hydrateFromCloudDatabase(window.currentOrgId || 'default');
  }
  notifyUiUpdate();
  return getCloudStatus();
}

export async function disconnectCloudDatabase() {
  if (!auth) return;
  await signOut(auth);
  currentFirebaseUser = null;
  ensuredOrgIds.clear();
  knownExistingPaths.clear();
  notifyUiUpdate();
}

async function ensureUserProfileDocs(user) {
  if (!db || !user || !user.emailVerified) return;
  const uid = sanitizeDocId(user.uid, 'USR');
  const pubPath = `users/${uid}`;
  const pubRef = doc(db, 'users', uid);
  const activeOrgId = sanitizeDocId(window.currentOrgId || 'default', 'org');
  const isBootstrappedAdmin = String(user.email || '').toLowerCase() === 'victoriastevie75@gmail.com';

  try {
    const snap = await getDoc(pubRef);
    if (!snap.exists()) {
      await setDoc(pubRef, {
        uid,
        displayName: clampStr(user.displayName || user.email || 'POS Operator', 120, 'POS Operator'),
        role: isBootstrappedAdmin ? 'admin' : 'cashier',
        activeOrgId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else {
      await updateDoc(pubRef, {
        displayName: clampStr(user.displayName || snap.data().displayName || 'POS Operator', 120, 'POS Operator'),
        activeOrgId,
        updatedAt: serverTimestamp()
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, pubPath);
  }

  const privPath = `users/${uid}/private/info`;
  const privRef = doc(db, 'users', uid, 'private', 'info');
  try {
    const privSnap = await getDoc(privRef);
    if (!privSnap.exists()) {
      await setDoc(privRef, {
        uid,
        email: clampStr(user.email || '', 160),
        phone: clampStr(user.phoneNumber || '', 40),
        updatedAt: serverTimestamp()
      });
    } else {
      await updateDoc(privRef, {
        email: clampStr(user.email || privSnap.data().email || '', 160),
        phone: clampStr(user.phoneNumber || privSnap.data().phone || '', 40),
        updatedAt: serverTimestamp()
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, privPath);
  }
}

export async function ensureOrganizationDoc(orgObj) {
  const user = requireVerifiedAuth();
  if (!user || !orgObj) return null;
  const orgId = sanitizeDocId(orgObj.id || 'default', 'org');
  const docPath = `organizations/${orgId}`;
  const ref = doc(db, 'organizations', orgId);

  const updatable = {
    name: clampStr(orgObj.name || 'Main Store / Headquarters', 120, 'Main Store / Headquarters'),
    code: clampStr(orgObj.code || 'HQ-01', 32, 'HQ-01'),
    businessType: clampStr(orgObj.businessType || 'Retail & Supermarket', 80),
    region: clampStr(orgObj.region || 'East Africa', 60),
    timezone: clampStr(orgObj.timezone || 'Africa/Nairobi', 60),
    currency: clampStr(orgObj.currency || 'KES', 8, 'KES').slice(0, 8),
    currencySymbol: clampStr(orgObj.currencySymbol || 'KSh', 12, 'KSh'),
    phone: clampStr(orgObj.phone || '', 40),
    email: clampStr(orgObj.email || user.email || '', 160),
    address: clampStr(orgObj.address || '', 240),
    taxPin: clampStr(orgObj.taxPin || '', 40),
    vatRate: Math.min(100, safeNum(orgObj.vatRate, 16, 0)),
    receiptHeader: clampStr(orgObj.receiptHeader || 'POKET STAR EPOS', 160),
    receiptFooter: clampStr(orgObj.receiptFooter || 'Thank you for shopping with us!', 240),
    updatedAt: serverTimestamp()
  };

  try {
    if (knownExistingPaths.has(docPath)) {
      await updateDoc(ref, updatable);
    } else {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          id: orgId,
          ownerUid: sanitizeDocId(user.uid, 'USR'),
          ...updatable,
          isDefault: Boolean(orgObj.isDefault || orgId === 'default'),
          createdAt: serverTimestamp()
        });
      } else {
        await updateDoc(ref, updatable);
      }
      knownExistingPaths.add(docPath);
    }
    ensuredOrgIds.add(orgId);
    return orgId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

function buildProductId(product) {
  if (product.id) return sanitizeDocId(product.id, 'PROD');
  const b = String(product.barcode || '').trim();
  if (b && b !== '-') return sanitizeDocId(`SKU-${b}`, 'PROD');
  return sanitizeDocId(`PROD-${String(product.name || 'item').toLowerCase().slice(0, 48)}`, 'PROD');
}

function buildProductUpdatable(product) {
  return {
    name: clampStr(product.name || 'Unnamed Product', 160, 'Unnamed Product'),
    barcode: clampStr(product.barcode || '-', 80, '-'),
    buyingPrice: safeNum(product.buyingPrice !== undefined ? product.buyingPrice : product.cost, 0, 0),
    price: safeNum(product.price, 0, 0),
    qty: safeNum(product.qty !== undefined ? product.qty : product.quantity, 0, 0),
    category: clampStr(product.category || 'General', 80, 'General'),
    taxRate: Math.min(100, safeNum(product.taxRate, 16, 0)),
    updatedAt: serverTimestamp()
  };
}

export async function syncProductToCloud(orgId, product) {
  const user = requireVerifiedAuth();
  if (!user || !product) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const prodId = buildProductId(product);
  const docPath = `organizations/${safeOrgId}/products/${prodId}`;
  const ref = doc(db, 'organizations', safeOrgId, 'products', prodId);

  try {
    const fields = buildProductUpdatable(product);
    if (knownExistingPaths.has(docPath)) {
      await updateDoc(ref, fields);
    } else {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          id: prodId,
          orgId: safeOrgId,
          ownerUid: sanitizeDocId(user.uid, 'USR'),
          ...fields,
          createdAt: serverTimestamp()
        });
      } else {
        await updateDoc(ref, fields);
      }
      knownExistingPaths.add(docPath);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteProductFromCloud(orgId, product) {
  const user = requireVerifiedAuth();
  if (!user || !product) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const prodId = buildProductId(product);
  const docPath = `organizations/${safeOrgId}/products/${prodId}`;
  try {
    await deleteDoc(doc(db, 'organizations', safeOrgId, 'products', prodId));
    knownExistingPaths.delete(docPath);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export async function syncSaleToCloud(orgId, sale) {
  const user = requireVerifiedAuth();
  if (!user || !sale) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const saleId = sanitizeDocId(sale.id || `TXN-${Date.now()}`, 'TXN');
  const docPath = `organizations/${safeOrgId}/sales/${saleId}`;
  const ref = doc(db, 'organizations', safeOrgId, 'sales', saleId);
  const allowedMethods = ['cash', 'mpesa', 'card', 'split', 'credit'];
  const rawMethod = String(sale.paymentMethod || 'cash').toLowerCase();
  const paymentMethod = allowedMethods.includes(rawMethod) ? rawMethod : 'cash';

  const items = Array.isArray(sale.items)
    ? sale.items.slice(0, 100).map((it) => ({
        barcode: clampStr(it.barcode || '-', 80, '-'),
        name: clampStr(it.name || 'Item', 160, 'Item'),
        retailPrice: safeNum(it.retailPrice ?? it.price, 0, 0),
        price: safeNum(it.price ?? it.retailPrice, 0, 0),
        taxRate: Math.min(100, safeNum(it.taxRate, 16, 0)),
        qty: safeNum(it.qty, 1, 0)
      }))
    : [];

  try {
    if (knownExistingPaths.has(docPath)) return;
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: saleId,
        orgId: safeOrgId,
        ownerUid: sanitizeDocId(user.uid, 'USR'),
        ref: clampStr(sale.ref || saleId, 64, saleId),
        cashier: clampStr(sale.cashier || 'admin', 120, 'admin'),
        cashierId: clampStr(sale.cashierId || 'USR-001', 128, 'USR-001'),
        tillId: clampStr(sale.tillId || 'Till-01', 40, 'Till-01'),
        items,
        subtotal: safeNum(sale.subtotal, 0, 0),
        tax: safeNum(sale.tax, 0, 0),
        discount: safeNum(sale.discount, 0, 0),
        total: safeNum(sale.total ?? sale.subtotal, 0, 0),
        paymentMethod,
        tendered: safeNum(sale.tendered ?? sale.subtotal, 0, 0),
        change: safeNum(sale.change, 0, 0),
        status: sale.status === 'voided' ? 'voided' : 'completed',
        timestamp: clampStr(sale.timestamp || new Date().toISOString(), 64),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    }
    knownExistingPaths.add(docPath);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function syncVoidedSaleToCloud(orgId, voidRecord, saleIdToMarkVoid = null) {
  const user = requireVerifiedAuth();
  if (!user || !voidRecord) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const voidId = sanitizeDocId(voidRecord.id || voidRecord.ref || `VOID-${Date.now()}`, 'VOID');
  const voidPath = `organizations/${safeOrgId}/voidedSales/${voidId}`;

  try {
    if (!knownExistingPaths.has(voidPath)) {
      const voidRef = doc(db, 'organizations', safeOrgId, 'voidedSales', voidId);
      const snap = await getDoc(voidRef);
      if (!snap.exists()) {
        await setDoc(voidRef, {
          id: voidId,
          orgId: safeOrgId,
          ownerUid: sanitizeDocId(user.uid, 'USR'),
          ref: clampStr(voidRecord.ref || voidId, 64, voidId),
          cashier: clampStr(voidRecord.cashier || 'admin', 120, 'admin'),
          reason: clampStr(voidRecord.reason || 'Customer return', 240, 'Customer return'),
          amount: safeNum(voidRecord.amount, 0, 0),
          items: Array.isArray(voidRecord.items) ? voidRecord.items.slice(0, 100) : [],
          timestamp: clampStr(voidRecord.timestamp || new Date().toISOString(), 64),
          createdAt: serverTimestamp()
        });
      }
      knownExistingPaths.add(voidPath);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, voidPath);
  }

  if (saleIdToMarkVoid) {
    const cleanSaleId = sanitizeDocId(saleIdToMarkVoid, 'TXN');
    const salePath = `organizations/${safeOrgId}/sales/${cleanSaleId}`;
    try {
      const saleRef = doc(db, 'organizations', safeOrgId, 'sales', cleanSaleId);
      const saleSnap = await getDoc(saleRef);
      if (saleSnap.exists() && saleSnap.data().status !== 'voided') {
        await updateDoc(saleRef, {
          status: 'voided',
          updatedAt: serverTimestamp()
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, salePath);
    }
  }
}

export async function syncHeldSaleToCloud(orgId, heldSale, status = 'held') {
  const user = requireVerifiedAuth();
  if (!user || !heldSale) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const holdId = sanitizeDocId(`HOLD-${heldSale.id || Date.now()}`, 'HOLD');
  const docPath = `organizations/${safeOrgId}/heldSales/${holdId}`;
  const ref = doc(db, 'organizations', safeOrgId, 'heldSales', holdId);

  try {
    if (knownExistingPaths.has(docPath)) {
      if (status !== 'held') {
        await updateDoc(ref, { status, updatedAt: serverTimestamp() });
      }
      return;
    }
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: holdId,
        orgId: safeOrgId,
        ownerUid: sanitizeDocId(user.uid, 'USR'),
        items: Array.isArray(heldSale.items) ? heldSale.items.slice(0, 100) : [],
        subtotal: safeNum(heldSale.subtotal, 0, 0),
        timestamp: clampStr(heldSale.timestamp || new Date().toLocaleTimeString(), 64),
        status: 'held',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else if (status !== 'held' && snap.data().status === 'held') {
      await updateDoc(ref, {
        status,
        updatedAt: serverTimestamp()
      });
    }
    knownExistingPaths.add(docPath);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function syncInvoiceToCloud(orgId, inv) {
  const user = requireVerifiedAuth();
  if (!user || !inv) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const invId = sanitizeDocId(inv.id || `INV-${Date.now()}`, 'INV');
  const docPath = `organizations/${safeOrgId}/invoices/${invId}`;
  const ref = doc(db, 'organizations', safeOrgId, 'invoices', invId);
  const validStatuses = ['UNPAID / CREDIT', 'PARTIAL', 'PAID', 'CANCELLED'];
  const status = validStatuses.includes(inv.status) ? inv.status : 'UNPAID / CREDIT';
  const type = inv.type === 'SUPPLIER_PURCHASE' ? 'SUPPLIER_PURCHASE' : 'CUSTOMER_INVOICE';

  try {
    if (knownExistingPaths.has(docPath)) {
      await updateDoc(ref, {
        status,
        notes: clampStr(inv.notes || '', 500),
        updatedAt: serverTimestamp()
      });
    } else {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          id: invId,
          orgId: safeOrgId,
          ownerUid: sanitizeDocId(user.uid, 'USR'),
          type,
          partyName: clampStr(inv.partyName || 'Customer', 160, 'Customer'),
          partyPin: clampStr(inv.partyPin || inv.partyInvoiceNo || '', 64),
          date: clampStr(inv.date || new Date().toISOString().split('T')[0], 40),
          dueDate: clampStr(inv.dueDate || inv.date || '', 40),
          terms: clampStr(inv.terms || 'Net 14 Days', 80),
          items: Array.isArray(inv.items) ? inv.items.slice(0, 100) : [],
          subtotal: safeNum(inv.subtotal, 0, 0),
          vat16: safeNum(inv.vat16, 0, 0),
          exempt: safeNum(inv.exempt, 0, 0),
          total: safeNum(inv.total, 0, 0),
          status,
          notes: clampStr(inv.notes || '', 500),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      } else {
        await updateDoc(ref, {
          status,
          notes: clampStr(inv.notes || '', 500),
          updatedAt: serverTimestamp()
        });
      }
      knownExistingPaths.add(docPath);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function syncStaffToCloud(orgId, staff) {
  const user = requireVerifiedAuth();
  if (!user || !staff) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const staffId = sanitizeDocId(staff.id || `USR-${Date.now()}`, 'USR');
  const staffPath = `organizations/${safeOrgId}/staff/${staffId}`;
  const staffRef = doc(db, 'organizations', safeOrgId, 'staff', staffId);
  const validRoles = ['admin', 'manager', 'cashier', 'clerk'];
  const role = validRoles.includes(String(staff.role || '').toLowerCase())
    ? String(staff.role).toLowerCase()
    : 'cashier';
  const permissions = Array.isArray(staff.permissions)
    ? staff.permissions.slice(0, 12).map((p) => clampStr(p, 40)).filter(Boolean)
    : ['sales'];

  try {
    const updatable = {
      name: clampStr(staff.name || staff.username || 'Operator', 120, 'Operator'),
      role,
      tillId: clampStr(staff.tillId || 'Till-01', 40, 'Till-01'),
      status: staff.status === 'suspended' ? 'suspended' : 'active',
      permissions,
      updatedAt: serverTimestamp()
    };
    if (knownExistingPaths.has(staffPath)) {
      await updateDoc(staffRef, updatable);
    } else {
      const snap = await getDoc(staffRef);
      if (!snap.exists()) {
        await setDoc(staffRef, {
          id: staffId,
          orgId: safeOrgId,
          ownerUid: sanitizeDocId(user.uid, 'USR'),
          username: clampStr(staff.username || staff.name || staffId, 60, staffId),
          ...updatable,
          createdAt: serverTimestamp()
        });
      } else {
        await updateDoc(staffRef, updatable);
      }
      knownExistingPaths.add(staffPath);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, staffPath);
  }

  // Isolated private PII & hashed PIN
  const credPath = `organizations/${safeOrgId}/staff/${staffId}/private/credentials`;
  const credRef = doc(db, 'organizations', safeOrgId, 'staff', staffId, 'private', 'credentials');
  const pinHash = staff.pin ? await sha256Hex(staff.pin) : '';

  try {
    const credSnap = await getDoc(credRef);
    const credFields = {
      phone: clampStr(staff.phone || '', 40),
      email: clampStr(staff.email || '', 160),
      pinHash: pinHash || (credSnap.exists() ? credSnap.data().pinHash || '' : ''),
      updatedAt: serverTimestamp()
    };
    if (!credSnap.exists()) {
      await setDoc(credRef, {
        staffId,
        orgId: safeOrgId,
        ownerUid: sanitizeDocId(user.uid, 'USR'),
        ...credFields
      });
    } else {
      await updateDoc(credRef, credFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, credPath);
  }
}

export async function syncSettingsToCloud(orgId, settingsSnapshot) {
  const user = requireVerifiedAuth();
  if (!user || !settingsSnapshot) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const docPath = `organizations/${safeOrgId}/settings/pos`;
  const ref = doc(db, 'organizations', safeOrgId, 'settings', 'pos');

  const theme = settingsSnapshot.theme === 'white' ? 'white' : 'dark';
  const printerWidth = settingsSnapshot.printerWidth === '58mm' ? '58mm' : '80mm';
  const validSizes = ['small', 'regular', 'large', 'xl'];
  const receiptSize = validSizes.includes(settingsSnapshot.receiptSize) ? settingsSnapshot.receiptSize : 'large';
  const receiptFormat = settingsSnapshot.receiptFormat === 'compact' ? 'compact' : 'standard';

  const fields = {
    theme,
    activePrinterDriverId: clampStr(settingsSnapshot.activePrinterDriverId || 'drv-escpos-generic', 128, 'drv-escpos-generic'),
    printerWidth,
    receiptSize,
    receiptFormat,
    autoPrint: Boolean(settingsSnapshot.autoPrint),
    printSound: settingsSnapshot.printSound !== false,
    spoolServer: settingsSnapshot.spoolServer !== false,
    silentPrintMode: settingsSnapshot.silentPrintMode !== false,
    storeName: clampStr(settingsSnapshot.storeName || '', 120),
    storeAddress: clampStr(settingsSnapshot.storeAddress || '', 200),
    poBox: clampStr(settingsSnapshot.poBox || '', 120),
    mobile: clampStr(settingsSnapshot.mobile || '', 40),
    vatPin: clampStr(settingsSnapshot.vatPin || '', 60),
    terminalName: clampStr(settingsSnapshot.terminalName || 'SERVER-PC', 60),
    returnPolicy: clampStr(settingsSnapshot.returnPolicy || '', 200),
    footer1: clampStr(settingsSnapshot.footer1 || '', 160),
    footer2: clampStr(settingsSnapshot.footer2 || '', 160),
    updatedAt: serverTimestamp()
  };

  try {
    if (knownExistingPaths.has(docPath)) {
      await updateDoc(ref, fields);
    } else {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          orgId: safeOrgId,
          ownerUid: sanitizeDocId(user.uid, 'USR'),
          ...fields
        });
      } else {
        await updateDoc(ref, fields);
      }
      knownExistingPaths.add(docPath);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function syncPrinterDriverToCloud(orgId, drv) {
  const user = requireVerifiedAuth();
  if (!user || !drv) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const drvId = sanitizeDocId(drv.id || `DRV-${Date.now()}`, 'DRV');
  const docPath = `organizations/${safeOrgId}/printerDrivers/${drvId}`;
  const ref = doc(db, 'organizations', safeOrgId, 'printerDrivers', drvId);

  const updatable = {
    name: clampStr(drv.name || 'Printer Driver', 120, 'Printer Driver'),
    brand: clampStr(drv.brand || 'Generic', 60),
    emulation: clampStr(drv.emulation || 'ESC/POS', 40),
    width: drv.width === '58mm' ? '58mm' : '80mm',
    columns: Math.min(120, Math.max(16, safeNum(drv.columns, 42, 16))),
    baudRate: Math.min(921600, Math.max(1200, safeNum(drv.baudRate, 9600, 1200))),
    initCommand: clampStr(drv.initCommand || '1B40', 40),
    cutCommand: clampStr(drv.cutCommand || '1D564100', 40),
    drawerKick: clampStr(drv.drawerKick || '1B700019FA', 40),
    codepage: clampStr(drv.codepage || 'PC437', 32),
    feedLines: Math.min(20, Math.max(0, safeNum(drv.feedLines, 3, 0))),
    updatedAt: serverTimestamp()
  };

  try {
    if (knownExistingPaths.has(docPath)) {
      await updateDoc(ref, updatable);
    } else {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          id: drvId,
          orgId: safeOrgId,
          ownerUid: sanitizeDocId(user.uid, 'USR'),
          ...updatable,
          isBuiltIn: Boolean(drv.isBuiltIn),
          createdAt: serverTimestamp()
        });
      } else {
        await updateDoc(ref, updatable);
      }
      knownExistingPaths.add(docPath);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function logCloudAuditEvent(orgId, event, severity = 'INFO', detail = '') {
  const user = requireVerifiedAuth();
  if (!user) return;
  const safeOrgId = await ensureOrgIfNeeded(orgId);
  const logId = sanitizeDocId(`LOG-${Date.now()}-${Math.floor(Math.random() * 1000)}`, 'LOG');
  const docPath = `organizations/${safeOrgId}/auditLogs/${logId}`;
  const validSeverity = ['INFO', 'WARNING', 'CRITICAL'].includes(severity) ? severity : 'INFO';

  try {
    await setDoc(doc(db, 'organizations', safeOrgId, 'auditLogs', logId), {
      id: logId,
      orgId: safeOrgId,
      ownerUid: sanitizeDocId(user.uid, 'USR'),
      event: clampStr(event || 'SYSTEM_EVENT', 80, 'SYSTEM_EVENT'),
      severity: validSeverity,
      detail: clampStr(detail || 'POS system database event recorded.', 400, 'POS system event.'),
      createdAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function getCloudCollectionCounts(orgId) {
  const user = requireVerifiedAuth();
  if (!user) return null;
  const safeOrgId = sanitizeDocId(orgId || 'default', 'org');
  const uid = sanitizeDocId(user.uid, 'USR');
  const subcollections = [
    'products',
    'sales',
    'heldSales',
    'voidedSales',
    'invoices',
    'staff',
    'printerDrivers',
    'settings',
    'auditLogs'
  ];

  const counts = { organizations: 0 };
  try {
    const orgQ = query(collection(db, 'organizations'), where('ownerUid', '==', uid), limit(100));
    const orgCount = await getCountFromServer(orgQ);
    counts.organizations = orgCount.data().count;
  } catch (e) {}

  await Promise.all(
    subcollections.map(async (sub) => {
      const pathStr = `organizations/${safeOrgId}/${sub}`;
      try {
        const q = query(collection(db, 'organizations', safeOrgId, sub), where('ownerUid', '==', uid));
        const snap = await getCountFromServer(q);
        counts[sub] = snap.data().count;
      } catch (error) {
        counts[sub] = 0;
      }
    })
  );

  return counts;
}

export async function hydrateFromCloudDatabase(orgId) {
  const user = requireVerifiedAuth();
  if (!user) return { loaded: false };
  const safeOrgId = sanitizeDocId(orgId || 'default', 'org');
  const uid = sanitizeDocId(user.uid, 'USR');

  // 1. Load Organizations owned by user
  const orgsPath = 'organizations';
  try {
    const orgQ = query(collection(db, orgsPath), where('ownerUid', '==', uid), limit(50));
    const orgSnap = await getDocs(orgQ);
    if (!orgSnap.empty && Array.isArray(window.organizationsList)) {
      const cloudOrgs = orgSnap.docs.map((d) => {
        knownExistingPaths.add(`organizations/${d.id}`);
        ensuredOrgIds.add(d.id);
        return d.data();
      });
      cloudOrgs.forEach((co) => {
        const idx = window.organizationsList.findIndex((o) => o.id === co.id);
        if (idx >= 0) {
          window.organizationsList[idx] = { ...window.organizationsList[idx], ...co };
        } else {
          window.organizationsList.push(co);
        }
      });
      if (typeof window.renderOrgsTab === 'function') window.renderOrgsTab();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, orgsPath);
  }

  // Ensure active org doc exists in Firestore before querying subcollections
  const orgRef = doc(db, 'organizations', safeOrgId);
  const orgExistsSnap = await getDoc(orgRef);
  if (!orgExistsSnap.exists()) {
    return { loaded: false, reason: 'org_not_seeded_yet' };
  }
  knownExistingPaths.add(`organizations/${safeOrgId}`);
  ensuredOrgIds.add(safeOrgId);

  let updatedAny = false;

  // 2. Load Cloud Sales (bounded)
  const salesPath = `organizations/${safeOrgId}/sales`;
  try {
    const q = query(collection(db, 'organizations', safeOrgId, 'sales'), where('ownerUid', '==', uid), limit(250));
    const snap = await getDocs(q);
    if (!snap.empty && window.state) {
      const existingIds = new Set((window.state.sales || []).map((s) => s.id));
      snap.docs.forEach((d) => {
        knownExistingPaths.add(`${salesPath}/${d.id}`);
        const s = d.data();
        if (s.status !== 'voided' && !existingIds.has(s.id)) {
          window.state.sales.push(s);
          updatedAny = true;
        }
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, salesPath);
  }

  // 3. Load Invoices
  const invPath = `organizations/${safeOrgId}/invoices`;
  try {
    const q = query(collection(db, 'organizations', safeOrgId, 'invoices'), where('ownerUid', '==', uid), limit(150));
    const snap = await getDocs(q);
    if (!snap.empty && window.state) {
      const existingIds = new Set((window.state.invoices || []).map((i) => i.id));
      snap.docs.forEach((d) => {
        knownExistingPaths.add(`${invPath}/${d.id}`);
        const inv = d.data();
        if (!existingIds.has(inv.id)) {
          window.state.invoices.push(inv);
          updatedAny = true;
        }
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, invPath);
  }

  // 4. Load Held Sales
  const heldPath = `organizations/${safeOrgId}/heldSales`;
  try {
    const q = query(collection(db, 'organizations', safeOrgId, 'heldSales'), where('ownerUid', '==', uid), limit(50));
    const snap = await getDocs(q);
    if (!snap.empty && window.state) {
      const existingIds = new Set((window.state.heldSales || []).map((h) => `HOLD-${h.id}`));
      snap.docs.forEach((d) => {
        knownExistingPaths.add(`${heldPath}/${d.id}`);
        const h = d.data();
        if (h.status === 'held' && !existingIds.has(h.id)) {
          window.state.heldSales.push({
            id: h.id.replace(/^HOLD-/, ''),
            items: h.items || [],
            subtotal: h.subtotal || 0,
            timestamp: h.timestamp || ''
          });
          updatedAny = true;
        }
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, heldPath);
  }

  // 5. Load Voided Sales
  const voidPath = `organizations/${safeOrgId}/voidedSales`;
  try {
    const q = query(collection(db, 'organizations', safeOrgId, 'voidedSales'), where('ownerUid', '==', uid), limit(100));
    const snap = await getDocs(q);
    if (!snap.empty && window.state) {
      const existingRefs = new Set((window.state.voidedSales || []).map((v) => v.ref || v.id));
      snap.docs.forEach((d) => {
        knownExistingPaths.add(`${voidPath}/${d.id}`);
        const v = d.data();
        if (!existingRefs.has(v.ref || v.id)) {
          window.state.voidedSales.push(v);
          updatedAny = true;
        }
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, voidPath);
  }

  // 6. Load Cloud Products (merge with catalog)
  const prodPath = `organizations/${safeOrgId}/products`;
  try {
    const q = query(collection(db, 'organizations', safeOrgId, 'products'), where('ownerUid', '==', uid), limit(2500));
    const snap = await getDocs(q);
    if (!snap.empty && window.state && Array.isArray(window.state.products)) {
      const byBarcode = new Map();
      window.state.products.forEach((p, idx) => {
        if (p.barcode && p.barcode !== '-') byBarcode.set(String(p.barcode).toLowerCase(), idx);
      });
      snap.docs.forEach((d) => {
        knownExistingPaths.add(`${prodPath}/${d.id}`);
        const cp = d.data();
        const key = String(cp.barcode || '').toLowerCase();
        if (key && byBarcode.has(key)) {
          const idx = byBarcode.get(key);
          window.state.products[idx] = { ...window.state.products[idx], ...cp };
        } else {
          window.state.products.push(cp);
        }
      });
      updatedAny = true;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, prodPath);
  }

  // 7. Load Staff Roster
  const staffPath = `organizations/${safeOrgId}/staff`;
  try {
    const q = query(collection(db, 'organizations', safeOrgId, 'staff'), where('ownerUid', '==', uid), limit(100));
    const snap = await getDocs(q);
    if (!snap.empty && window.state) {
      const byId = new Map((window.state.users || []).map((u, idx) => [u.id, idx]));
      snap.docs.forEach((d) => {
        knownExistingPaths.add(`${staffPath}/${d.id}`);
        const st = d.data();
        if (byId.has(st.id)) {
          window.state.users[byId.get(st.id)] = { ...window.state.users[byId.get(st.id)], ...st };
        } else {
          window.state.users.push(st);
        }
      });
      updatedAny = true;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, staffPath);
  }

  // 8. Load POS Settings
  const settingsPath = `organizations/${safeOrgId}/settings/pos`;
  try {
    const setSnap = await getDoc(doc(db, 'organizations', safeOrgId, 'settings', 'pos'));
    if (setSnap.exists()) {
      knownExistingPaths.add(settingsPath);
      const cfg = setSnap.data();
      if (cfg.theme) localStorage.setItem('pos_theme', cfg.theme);
      if (cfg.activePrinterDriverId) localStorage.setItem('pos_active_driver_id', cfg.activePrinterDriverId);
      if (cfg.printerWidth) localStorage.setItem('pos_printer_width', cfg.printerWidth);
      if (cfg.receiptSize) localStorage.setItem('pos_receipt_size', cfg.receiptSize);
      if (cfg.receiptFormat) localStorage.setItem('pos_receipt_format', cfg.receiptFormat);
      if (cfg.storeName) localStorage.setItem('pos_store_name', cfg.storeName);
      updatedAny = true;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, settingsPath);
  }

  if (updatedAny) {
    if (typeof window.reindexProducts === 'function') window.reindexProducts();
    if (typeof window.saveState === 'function') window.saveState(true, false);
    if (typeof window.renderProductSidebar === 'function') window.renderProductSidebar();
    if (typeof window.renderProductsListTab === 'function') window.renderProductsListTab();
    if (typeof window.renderHoldSales === 'function') window.renderHoldSales();
    if (typeof window.renderInvoicesList === 'function') window.renderInvoicesList();
    if (typeof window.renderUsersListTab === 'function') window.renderUsersListTab();
    if (typeof window.updateReports === 'function') window.updateReports();
  }

  notifyUiUpdate();
  return { loaded: true, updatedAny };
}

/**
 * Full System Data Backup/Sync to Firestore (Explicit User Action)
 * Pushes all organizations, products, sales, held carts, voided sales,
 * invoices, staff (with isolated PII/hashed PINs), printer drivers, and settings.
 */
export async function syncAllSystemDataToFirestore(onProgress = null) {
  const user = requireVerifiedAuth();
  if (!user) {
    throw new Error('Please connect your Google account to sync data to the Cloud Database.');
  }

  const org = window.currentOrg || { id: window.currentOrgId || 'default', name: 'Main Store / Headquarters', code: 'HQ-01' };
  const safeOrgId = await ensureOrganizationDoc(org);
  const uid = sanitizeDocId(user.uid, 'USR');
  const st = window.state || {};

  let syncedCount = 0;
  const report = (msg) => {
    if (typeof onProgress === 'function') onProgress(msg, syncedCount);
  };

  // Helper to pre-fetch existing IDs for a subcollection in one query
  const fetchExistingIds = async (sub, maxLim = 500) => {
    const ids = new Set();
    try {
      const snap = await getDocs(
        query(collection(db, 'organizations', safeOrgId, sub), where('ownerUid', '==', uid), limit(maxLim))
      );
      snap.docs.forEach((d) => {
        ids.add(d.id);
        knownExistingPaths.add(`organizations/${safeOrgId}/${sub}/${d.id}`);
      });
    } catch (e) {}
    return ids;
  };

  // Helper to commit an array of write operations in bounded 350-op batches
  const commitInBatches = async (items, buildOpFn, labelPath) => {
    const CHUNK_SIZE = 350;
    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const chunk = items.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      let ops = 0;
      for (const item of chunk) {
        if (buildOpFn(batch, item)) ops++;
      }
      if (ops > 0) {
        try {
          await batch.commit();
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, labelPath);
        }
      }
      syncedCount += chunk.length;
    }
  };

  // 1. Sync other registered organizations concurrently
  if (Array.isArray(window.organizationsList) && window.organizationsList.length > 0) {
    await Promise.all(window.organizationsList.map(async (o) => {
      await ensureOrganizationDoc(o);
      syncedCount++;
    }));
  }
  report('Organizations synced...');

  // 2. Sync POS Settings & pre-fetch existing IDs across collections in parallel
  const settingsSnapshot = {
    theme: st.theme || 'dark',
    activePrinterDriverId: st.activePrinterDriverId || 'drv-escpos-generic',
    printerWidth: localStorage.getItem('pos_printer_width') || '80mm',
    receiptSize: localStorage.getItem('pos_receipt_size') || 'large',
    receiptFormat: localStorage.getItem('pos_receipt_format') || 'standard',
    autoPrint: localStorage.getItem('pos_auto_print') === 'true',
    printSound: localStorage.getItem('pos_print_sound') !== 'false',
    spoolServer: localStorage.getItem('pos_spool_server') !== 'false',
    silentPrintMode: localStorage.getItem('pos_silent_print_mode') !== 'false',
    storeName: localStorage.getItem('pos_store_name') || org.name || 'POKET STAR EPOS',
    storeAddress: localStorage.getItem('pos_store_address') || org.address || '',
    poBox: localStorage.getItem('pos_store_pobox') || '',
    mobile: localStorage.getItem('pos_store_mobile') || org.phone || '',
    vatPin: localStorage.getItem('pos_store_vat_pin') || org.taxPin || '',
    terminalName: localStorage.getItem('pos_terminal_name') || 'SERVER-PC',
    returnPolicy: localStorage.getItem('pos_return_policy') || '',
    footer1: localStorage.getItem('pos_receipt_footer_1') || org.receiptFooter || '',
    footer2: localStorage.getItem('pos_receipt_footer_2') || ''
  };

  const [
    ,
    existingDriverIds,
    existingInvIds,
    existingHeldIds,
    existingVoidIds,
    existingSaleIds,
    existingProductIds
  ] = await Promise.all([
    syncSettingsToCloud(safeOrgId, settingsSnapshot),
    fetchExistingIds('printerDrivers', 100),
    fetchExistingIds('invoices', 500),
    fetchExistingIds('heldSales', 100),
    fetchExistingIds('voidedSales', 500),
    fetchExistingIds('sales', 500),
    fetchExistingIds('products', 3000)
  ]);
  syncedCount++;
  report('Terminal settings & index maps ready...');

  // 3. Batch sync Printer Drivers
  await commitInBatches(st.printerDrivers || [], (batch, drv) => {
    const drvId = sanitizeDocId(drv.id || `DRV-${Date.now()}`, 'DRV');
    const ref = doc(db, 'organizations', safeOrgId, 'printerDrivers', drvId);
    const updatable = {
      name: clampStr(drv.name || 'Printer Driver', 120, 'Printer Driver'),
      brand: clampStr(drv.brand || 'Generic', 60),
      emulation: clampStr(drv.emulation || 'ESC/POS', 40),
      width: drv.width === '58mm' ? '58mm' : '80mm',
      columns: Math.min(120, Math.max(16, safeNum(drv.columns, 42, 16))),
      baudRate: Math.min(921600, Math.max(1200, safeNum(drv.baudRate, 9600, 1200))),
      initCommand: clampStr(drv.initCommand || '1B40', 40),
      cutCommand: clampStr(drv.cutCommand || '1D564100', 40),
      drawerKick: clampStr(drv.drawerKick || '1B700019FA', 40),
      codepage: clampStr(drv.codepage || 'PC437', 32),
      feedLines: Math.min(20, Math.max(0, safeNum(drv.feedLines, 3, 0))),
      updatedAt: serverTimestamp()
    };
    if (existingDriverIds.has(drvId)) {
      batch.update(ref, updatable);
    } else {
      batch.set(ref, { id: drvId, orgId: safeOrgId, ownerUid: uid, ...updatable, isBuiltIn: Boolean(drv.isBuiltIn), createdAt: serverTimestamp() });
      existingDriverIds.add(drvId);
      knownExistingPaths.add(`organizations/${safeOrgId}/printerDrivers/${drvId}`);
    }
    return true;
  }, `organizations/${safeOrgId}/printerDrivers`);
  report('Printer drivers synced...');

  // 4. Sync Staff & Isolated Credentials concurrently
  await Promise.all((st.users || []).map(async (u) => {
    await syncStaffToCloud(safeOrgId, u);
    syncedCount++;
  }));
  report('Staff registry synced...');

  // 5. Batch sync Invoices
  const validInvStatuses = ['UNPAID / CREDIT', 'PARTIAL', 'PAID', 'CANCELLED'];
  await commitInBatches(st.invoices || [], (batch, inv) => {
    const invId = sanitizeDocId(inv.id || `INV-${Date.now()}`, 'INV');
    const ref = doc(db, 'organizations', safeOrgId, 'invoices', invId);
    const status = validInvStatuses.includes(inv.status) ? inv.status : 'UNPAID / CREDIT';
    const type = inv.type === 'SUPPLIER_PURCHASE' ? 'SUPPLIER_PURCHASE' : 'CUSTOMER_INVOICE';
    if (existingInvIds.has(invId)) {
      batch.update(ref, { status, notes: clampStr(inv.notes || '', 500), updatedAt: serverTimestamp() });
    } else {
      batch.set(ref, {
        id: invId,
        orgId: safeOrgId,
        ownerUid: uid,
        type,
        partyName: clampStr(inv.partyName || 'Customer', 160, 'Customer'),
        partyPin: clampStr(inv.partyPin || inv.partyInvoiceNo || '', 64),
        date: clampStr(inv.date || new Date().toISOString().split('T')[0], 40),
        dueDate: clampStr(inv.dueDate || inv.date || '', 40),
        terms: clampStr(inv.terms || 'Net 14 Days', 80),
        items: Array.isArray(inv.items) ? inv.items.slice(0, 100) : [],
        subtotal: safeNum(inv.subtotal, 0, 0),
        vat16: safeNum(inv.vat16, 0, 0),
        exempt: safeNum(inv.exempt, 0, 0),
        total: safeNum(inv.total, 0, 0),
        status,
        notes: clampStr(inv.notes || '', 500),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      existingInvIds.add(invId);
      knownExistingPaths.add(`organizations/${safeOrgId}/invoices/${invId}`);
    }
    return true;
  }, `organizations/${safeOrgId}/invoices`);
  report('Invoices & purchases synced...');

  // 6. Batch sync Held Sales & Voided Sales
  await commitInBatches(st.heldSales || [], (batch, hs) => {
    const holdId = sanitizeDocId(`HOLD-${hs.id || Date.now()}`, 'HOLD');
    if (existingHeldIds.has(holdId)) return false;
    const ref = doc(db, 'organizations', safeOrgId, 'heldSales', holdId);
    batch.set(ref, {
      id: holdId,
      orgId: safeOrgId,
      ownerUid: uid,
      items: Array.isArray(hs.items) ? hs.items.slice(0, 100) : [],
      subtotal: safeNum(hs.subtotal, 0, 0),
      timestamp: clampStr(hs.timestamp || new Date().toLocaleTimeString(), 64),
      status: 'held',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    existingHeldIds.add(holdId);
    knownExistingPaths.add(`organizations/${safeOrgId}/heldSales/${holdId}`);
    return true;
  }, `organizations/${safeOrgId}/heldSales`);

  await commitInBatches(st.voidedSales || [], (batch, vs) => {
    const voidId = sanitizeDocId(vs.id || vs.ref || `VOID-${Date.now()}`, 'VOID');
    if (existingVoidIds.has(voidId)) return false;
    const ref = doc(db, 'organizations', safeOrgId, 'voidedSales', voidId);
    batch.set(ref, {
      id: voidId,
      orgId: safeOrgId,
      ownerUid: uid,
      ref: clampStr(vs.ref || voidId, 64, voidId),
      cashier: clampStr(vs.cashier || 'admin', 120, 'admin'),
      reason: clampStr(vs.reason || 'Customer return', 240, 'Customer return'),
      amount: safeNum(vs.amount, 0, 0),
      items: Array.isArray(vs.items) ? vs.items.slice(0, 100) : [],
      timestamp: clampStr(vs.timestamp || new Date().toISOString(), 64),
      createdAt: serverTimestamp()
    });
    existingVoidIds.add(voidId);
    knownExistingPaths.add(`organizations/${safeOrgId}/voidedSales/${voidId}`);
    return true;
  }, `organizations/${safeOrgId}/voidedSales`);
  report('Held & voided ledgers synced...');

  // 7. Batch sync Sales Transactions (insert-only for missing records)
  const allowedMethods = ['cash', 'mpesa', 'card', 'split', 'credit'];
  await commitInBatches(st.sales || [], (batch, s) => {
    const saleId = sanitizeDocId(s.id || `TXN-${Date.now()}`, 'TXN');
    if (existingSaleIds.has(saleId)) return false;
    const ref = doc(db, 'organizations', safeOrgId, 'sales', saleId);
    const rawMethod = String(s.paymentMethod || 'cash').toLowerCase();
    const paymentMethod = allowedMethods.includes(rawMethod) ? rawMethod : 'cash';
    const items = Array.isArray(s.items)
      ? s.items.slice(0, 100).map((it) => ({
          barcode: clampStr(it.barcode || '-', 80, '-'),
          name: clampStr(it.name || 'Item', 160, 'Item'),
          retailPrice: safeNum(it.retailPrice ?? it.price, 0, 0),
          price: safeNum(it.price ?? it.retailPrice, 0, 0),
          taxRate: Math.min(100, safeNum(it.taxRate, 16, 0)),
          qty: safeNum(it.qty, 1, 0)
        }))
      : [];
    batch.set(ref, {
      id: saleId,
      orgId: safeOrgId,
      ownerUid: uid,
      ref: clampStr(s.ref || saleId, 64, saleId),
      cashier: clampStr(s.cashier || 'admin', 120, 'admin'),
      cashierId: clampStr(s.cashierId || 'USR-001', 128, 'USR-001'),
      tillId: clampStr(s.tillId || 'Till-01', 40, 'Till-01'),
      items,
      subtotal: safeNum(s.subtotal, 0, 0),
      tax: safeNum(s.tax, 0, 0),
      discount: safeNum(s.discount, 0, 0),
      total: safeNum(s.total ?? s.subtotal, 0, 0),
      paymentMethod,
      tendered: safeNum(s.tendered ?? s.subtotal, 0, 0),
      change: safeNum(s.change, 0, 0),
      status: s.status === 'voided' ? 'voided' : 'completed',
      timestamp: clampStr(s.timestamp || new Date().toISOString(), 64),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    existingSaleIds.add(saleId);
    knownExistingPaths.add(`organizations/${safeOrgId}/sales/${saleId}`);
    return true;
  }, `organizations/${safeOrgId}/sales`);
  report('Sales ledger synced...');

  // 8. Sync Product Catalog in chunked batches
  const prodPath = `organizations/${safeOrgId}/products`;
  const products = Array.isArray(st.products) ? st.products : [];
  const CHUNK_SIZE = 350;
  for (let i = 0; i < products.length; i += CHUNK_SIZE) {
    const chunk = products.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((p) => {
      const prodId = buildProductId(p);
      const ref = doc(db, 'organizations', safeOrgId, 'products', prodId);
      const updatable = buildProductUpdatable(p);
      if (existingProductIds.has(prodId)) {
        batch.update(ref, updatable);
      } else {
        batch.set(ref, {
          id: prodId,
          orgId: safeOrgId,
          ownerUid: uid,
          ...updatable,
          createdAt: serverTimestamp()
        });
        existingProductIds.add(prodId);
        knownExistingPaths.add(`${prodPath}/${prodId}`);
      }
    });
    try {
      await batch.commit();
      syncedCount += chunk.length;
      report(`Products synced (${Math.min(i + chunk.length, products.length)} / ${products.length})...`);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, prodPath);
    }
  }

  // 9. Append immutable audit log entry
  await logCloudAuditEvent(
    safeOrgId,
    'FULL_SYSTEM_DATABASE_SYNC',
    'INFO',
    `Synchronized ${syncedCount} records across all POS system collections to Firestore.`
  );

  notifyUiUpdate();
  return { syncedCount, orgId: safeOrgId };
}

// Expose global bridge for non-module scripts in index.html
window.posCloudDb = {
  init: initFirebaseDatabase,
  getStatus: getCloudStatus,
  connect: connectCloudDatabase,
  disconnect: disconnectCloudDatabase,
  ensureOrganization: ensureOrganizationDoc,
  syncProduct: syncProductToCloud,
  deleteProduct: deleteProductFromCloud,
  syncSale: syncSaleToCloud,
  syncVoidedSale: syncVoidedSaleToCloud,
  syncHeldSale: syncHeldSaleToCloud,
  syncInvoice: syncInvoiceToCloud,
  syncStaff: syncStaffToCloud,
  syncSettings: syncSettingsToCloud,
  syncPrinterDriver: syncPrinterDriverToCloud,
  logAudit: logCloudAuditEvent,
  getCollectionCounts: getCloudCollectionCounts,
  hydrate: hydrateFromCloudDatabase,
  syncAll: syncAllSystemDataToFirestore
};

// Auto-initialize on browser load
initFirebaseDatabase();
