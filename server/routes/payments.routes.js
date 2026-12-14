const express = require('express');
const router = express.Router();
const { requireAuth, sanitizeString } = require('../middleware/security');

/**
 * Payment Routes
 * Handles payment processing, method management, and transaction records
 */

router.get('/methods', (req, res) => {
  res.json({
    status: 'success',
    methods: [
      {
        id: 'cash',
        label: 'Cash',
        enabled: true
      },
      {
        id: 'mpesa',
        label: 'M-Pesa',
        enabled: true
      },
      {
        id: 'card',
        label: 'Card',
        enabled: true
      }
    ]
  });
});

router.post('/process', requireAuth, (req, res) => {
  const { method, amount, reference } = req.body || {};
  const cleanMethod = typeof method === 'string' ? sanitizeString(method, 32) : '';
  const numAmount = Number(amount);

  if (!cleanMethod || !Number.isFinite(numAmount) || numAmount <= 0) {
    return res.status(400).json({
      status: 'error',
      message: 'Valid payment method and positive amount are required'
    });
  }

  const transactionId = `TXN-${Date.now()}`;

  res.json({
    status: 'success',
    transaction: {
      id: transactionId,
      method: cleanMethod.toUpperCase(),
      amount: Math.round(numAmount * 100) / 100,
      reference: reference ? sanitizeString(String(reference), 64) : transactionId,
      timestamp: new Date().toISOString(),
      status: 'COMPLETED'
    }
  });
});

router.post('/validate', requireAuth, (req, res) => {
  const { method, amount } = req.body || {};
  const cleanMethod = typeof method === 'string' ? sanitizeString(method, 32) : '';
  const numAmount = Number(amount);

  if (!cleanMethod || !Number.isFinite(numAmount) || numAmount <= 0) {
    return res.status(400).json({
      status: 'invalid',
      message: 'Invalid payment details'
    });
  }

  res.json({
    status: 'valid',
    method: cleanMethod,
    amount: Math.round(numAmount * 100) / 100,
    fee: 0,
    total: Math.round(numAmount * 100) / 100
  });
});

router.get('/history', requireAuth, (req, res) => {
  res.json({
    status: 'success',
    transactions: [],
    total: 0
  });
});

module.exports = router;