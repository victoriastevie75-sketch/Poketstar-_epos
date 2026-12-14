const http = require('http');
const path = require('path');
const app = require('../../server');
const { verifyToken } = require('../middleware/auth.middleware');
const {
  resolveSafePath,
  generateSecureToken,
  verifySecureToken,
  sanitizePrinterName,
  sanitizeHtml
} = require('../middleware/security');

describe('Cybersecurity Penetration & Hardening Suite', () => {
  let server;
  let baseUrl;
  let adminToken;
  let adminCookie;
  let cashierToken;
  let tempCashierId;

  beforeAll(async () => {
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    // Authenticate as admin to mint valid test tokens for role-escalation checks
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: '1234' })
    });
    const loginData = await loginRes.json();
    adminToken = loginData.token;
    adminCookie = loginRes.headers.get('set-cookie') || '';

    // Create a temporary cashier account for privilege-escalation tests
    const uniq = Date.now().toString(36);
    const createRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({
        username: `sec_cashier_${uniq}`,
        name: 'Security Probe Cashier',
        role: 'cashier',
        pin: '4321'
      })
    });
    const created = await createRes.json();
    tempCashierId = created.user && created.user.id;

    const cashierLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `sec_cashier_${uniq}`, password: '4321' })
    });
    const cashierLoginData = await cashierLoginRes.json();
    cashierToken = cashierLoginData.token;
  });

  afterAll(async () => {
    if (tempCashierId && adminToken) {
      await fetch(`${baseUrl}/api/users/${encodeURIComponent(tempCashierId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` }
      }).catch(() => {});
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    await new Promise((resolve) => server.close(resolve));
  });

  describe('1. Sensitive Root & Data File Exposure Prevention', () => {
    const sensitivePaths = [
      '/users.json',
      '/sales.json',
      '/server.js',
      '/.env',
      '/package.json',
      '/data/organizations.json',
      '/web/users.json',
      '/web/sales.json'
    ];

    test.each(sensitivePaths)('blocks anonymous read of %s', async (targetPath) => {
      const res = await fetch(`${baseUrl}${targetPath}`);
      expect([403, 404]).toContain(res.status);
    });
  });

  describe('2. Unauthenticated Endpoint Lockout', () => {
    const protectedEndpoints = [
      { method: 'GET', path: '/api/users' },
      { method: 'GET', path: '/api/products' },
      { method: 'GET', path: '/api/sales' },
      { method: 'GET', path: '/api/security/test' },
      { method: 'POST', path: '/api/system/sync-exe' },
      { method: 'POST', path: '/api/printer/reset' },
      { method: 'GET', path: '/api/orgs/default/backup' },
      { method: 'GET', path: '/receipts/latest_receipt.txt' }
    ];

    test.each(protectedEndpoints)('rejects unauthenticated $method $path with 401', async ({ method, path: p }) => {
      const res = await fetch(`${baseUrl}${p}`, {
        method,
        headers: {
          'X-POS-Role': 'admin' // Attacker-spoofed header
        }
      });
      expect(res.status).toBe(401);
    });
  });

  describe('3. Privilege Escalation & Spoofed Role Header Rejection', () => {
    test('blocks cashier from admin-only endpoints even with X-POS-Role: admin header', async () => {
      const adminOnlyRequests = [
        fetch(`${baseUrl}/api/users`, {
          headers: { Authorization: `Bearer ${cashierToken}`, 'X-POS-Role': 'admin' }
        }),
        fetch(`${baseUrl}/api/security/test?role=admin`, {
          headers: { Authorization: `Bearer ${cashierToken}`, 'X-POS-Role': 'admin' }
        }),
        fetch(`${baseUrl}/api/printer/reset`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${cashierToken}`, 'X-POS-Role': 'admin' }
        }),
        fetch(`${baseUrl}/api/products`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cashierToken}`,
            'X-POS-Role': 'admin'
          },
          body: JSON.stringify({ name: 'Rogue Item', price: 100 })
        }),
        fetch(`${baseUrl}/api/orgs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cashierToken}`,
            'X-POS-Role': 'admin'
          },
          body: JSON.stringify({ name: 'Rogue Store' })
        })
      ];

      const responses = await Promise.all(adminOnlyRequests);
      for (const r of responses) {
        expect(r.status).toBe(403);
      }
    });
  });

  describe('4. Token Forgery & Auth Middleware Verification', () => {
    test('rejects missing or forged JWTs without falling back to a mock admin', () => {
      const mockNext = jest.fn();
      const makeRes = () => {
        const res = {};
        res.status = jest.fn(() => res);
        res.json = jest.fn(() => res);
        return res;
      };

      const res1 = makeRes();
      verifyToken({ headers: {}, cookies: {} }, res1, mockNext);
      expect(res1.status).toHaveBeenCalledWith(401);
      expect(mockNext).not.toHaveBeenCalled();

      const res2 = makeRes();
      verifyToken({ headers: { authorization: 'Bearer forged.jwt.signature' }, cookies: {} }, res2, mockNext);
      expect(res2.status).toHaveBeenCalledWith(401);
      expect(mockNext).not.toHaveBeenCalled();
    });

    test('rejects tampered HMAC-SHA256 tokens with escalated role payload', async () => {
      const valid = generateSecureToken({ id: 'USR-TEST', role: 'cashier' });
      const parts = valid.split('.');
      const forgedPayload = Buffer.from(JSON.stringify({ id: 'USR-TEST', role: 'admin', exp: Date.now() + 60000 })).toString('base64url');
      const tampered = `${parts[0]}.${forgedPayload}.${parts[2]}`;

      expect(verifySecureToken(tampered)).toBeNull();

      const res = await fetch(`${baseUrl}/api/users`, {
        headers: { Authorization: `Bearer ${tampered}` }
      });
      expect(res.status).toBe(401);
    });
  });

  describe('5. Path Traversal, XSS & Command Injection Defenses', () => {
    test('resolveSafePath prevents sibling-prefix and traversal escapes', () => {
      const base = '/app/applet/receipts';
      expect(resolveSafePath(base, '../../etc/passwd')).toBeNull();
      expect(resolveSafePath(base, '../receipts_evil/payload.txt')).toBeNull();
      const ok = resolveSafePath(base, 'latest_receipt.txt');
      expect(ok).toBe(path.join(base, 'latest_receipt.txt'));
    });

    test('blocks directory traversal on /api/printer/file endpoint', async () => {
      const res = await fetch(`${baseUrl}/api/printer/file/..%2F..%2Fusers.json`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      expect([400, 403, 404]).toContain(res.status);
      const body = await res.text();
      expect(body).not.toContain('pinHash');
    });

    test('sanitizes HTML/CSS injection attempts on /api/printer/view', async () => {
      const payload = encodeURIComponent('<script>alert(1)</script>');
      const res = await fetch(`${baseUrl}/api/printer/view?width=${payload}&size=${payload}`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).not.toContain('<script>alert(1)</script>');
    });

    test('neutralizes shell metacharacters and XSS vectors', () => {
      const dirtyPrinter = sanitizePrinterName('EPSON; rm -rf / | calc.exe `id` $(whoami)');
      expect(dirtyPrinter).not.toMatch(/[;|`$&]/);

      const safeText = sanitizeHtml('<script>alert(1)</script><img src=x onerror=alert(2)>');
      expect(safeText).not.toContain('<script>');
      expect(safeText).not.toContain('<img');
    });
  });

  describe('6. Credential Privacy & Verified Admin Controls', () => {
    test('admin login sets HttpOnly cookie and strips PIN hashes from user listings', async () => {
      expect(adminToken).toBeTruthy();
      expect(adminCookie.toLowerCase()).toContain('httponly');

      const usersRes = await fetch(`${baseUrl}/api/users`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      expect(usersRes.status).toBe(200);
      const data = await usersRes.json();
      expect(Array.isArray(data.users)).toBe(true);
      for (const u of data.users) {
        expect(u.pin).toBeUndefined();
        expect(u.pinHash).toBeUndefined();
      }
    });

    test('admin /api/security/test passes all 6 automated vectors', async () => {
      const res = await fetch(`${baseUrl}/api/security/test`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.allPassed).toBe(true);
      expect(data.passedChecks).toBe(data.totalChecks);
    });
  });
});
