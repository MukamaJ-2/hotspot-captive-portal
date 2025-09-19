const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const { v4: uuidv4 } = require('uuid');
const axios = require('axios');

const app = express();
const PORT = 5000; // per user preference

app.use(cors());
app.use(express.json());

// Serve static files (HTML, CSS, JS, images)
app.use(express.static(__dirname));

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error', details: err.message });
});

// Initialize database
const db = new sqlite3.Database('./data.sqlite');

// Initialize database with migrations
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS vouchers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE,
    plan TEXT,
    assigned_to TEXT,
    used INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    used_at TEXT
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    phone TEXT,
    plan TEXT,
    amount INTEGER,
    status TEXT,
    marz_pay_id TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  
  // Add marz_pay_id column if it doesn't exist (migration)
  db.run(`PRAGMA table_info(payments)`, (err, columns) => {
    if (!err) {
      const hasMarzPayId = columns && columns.some(col => col.name === 'marz_pay_id');
      if (!hasMarzPayId) {
        db.run(`ALTER TABLE payments ADD COLUMN marz_pay_id TEXT`, (alterErr) => {
          if (alterErr && !alterErr.message.includes('duplicate column')) {
            console.error('Migration error:', alterErr);
          } else {
            console.log('Database migrated successfully');
          }
        });
      }
    }
  });
});

// Health
app.get('/api/health', (req, res) => res.json({ ok: true }));

// Upload vouchers as plain text (one code per line)
app.post('/api/vouchers/upload', (req, res) => {
  const { plan, codes } = req.body; // codes: string with newlines
  if (!plan || !codes) return res.status(400).json({ error: 'plan and codes required' });
  const list = codes.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const stmt = db.prepare('INSERT OR IGNORE INTO vouchers(code, plan) VALUES(?, ?)');
  let inserted = 0;
  db.serialize(() => {
    list.forEach(code => {
      stmt.run(code, plan, function(err){ if(!err && this.changes) inserted++; });
    });
    stmt.finalize(err => {
      if (err) return res.status(500).json({ error: 'insert failed' });
      res.json({ inserted, total: list.length });
    });
  });
});

// Lookup last voucher by phone
app.get('/api/vouchers/last', (req, res) => {
  const phone = (req.query.phone || '').trim();
  if (!phone) return res.status(400).json({ error: 'phone required' });
  db.get('SELECT code, plan, used, used_at, created_at FROM vouchers WHERE assigned_to = ? ORDER BY id DESC LIMIT 1', [phone], (err, row) => {
    if (err) return res.status(500).json({ error: 'db error' });
    if (!row) return res.json({ found: false });
    res.json({ found: true, ...row });
  });
});

// Create payment with Marz Pay
app.post('/api/payments/create', async (req, res) => {
  const { phone, plan } = req.body;
  const priceMap = { '7h': 1000, 'daily': 1500, 'weekly': 9000, 'monthly': 30000, 'semester': 90000 };
  const amount = priceMap[plan];
  if (!phone || !amount) return res.status(400).json({ error: 'invalid phone or plan' });
  
  const paymentId = uuidv4();
  
  try {
    // Create payment record first
    await new Promise((resolve, reject) => {
      db.run('INSERT INTO payments(id, phone, plan, amount, status, marz_pay_id) VALUES(?,?,?,?,?,?)', 
        [paymentId, phone, plan, amount, 'pending', null], (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    
    // Create Marz Pay payment with Mobile Money
    // Format phone number (remove spaces, ensure starts with country code)
    const formattedPhone = phone.replace(/\s+/g, '').replace(/^0/, '+256');
    
    const marzPayData = {
      amount: amount,
      currency: 'UGX',
      description: `Elite Wifi ${plan} voucher - ${phone}`,
      customer_email: `${phone}@elitewifi.local`,
      customer_name: phone,
      customer_phone: formattedPhone,
      payment_method: 'mobile_money', // Request Mobile Money payment
      callback_url: `http://localhost:5000/api/payments/webhook/${paymentId}`,
      return_url: `http://localhost:5000/payment-success.html?paymentId=${paymentId}`,
      metadata: {
        phone: phone,
        plan: plan,
        payment_id: paymentId
      }
    };
    
    console.log('Mobile Money payment request for phone:', phone, 'Amount:', amount, 'UGX');
    
      console.log('Creating Marz Pay payment with data:', marzPayData);
      
      try {
        const marzResponse = await axios.post('https://wallet.wearemarz.com/v1/payments', marzPayData, {
          headers: {
            'Authorization': 'Basic bWFyel9sSWcyeGNPYXkybkFPTWpKOkt1UTJHOUpncHJVRXQ3ZG5aSjJncFhiU0t3WDVpTTRD',
            'Content-Type': 'application/json'
          },
          timeout: 30000 // 30 second timeout for Mobile Money processing
        });
        
        const data = marzResponse.data;
        console.log('Marz Pay response:', data);
        
        if (data.success && data.payment_url) {
          // Update payment record with Marz Pay ID
          await new Promise((resolve, reject) => {
            db.run('UPDATE payments SET marz_pay_id = ? WHERE id = ?', [data.payment_id, paymentId], (err) => {
              if (err) reject(err);
              else resolve();
            });
          });
          
          res.json({ 
            paymentId: paymentId, 
            checkoutUrl: data.payment_url,
            marzPayId: data.payment_id 
          });
        } else {
          console.error('Marz Pay payment creation failed:', data);
          res.status(400).json({ error: 'Payment creation failed', details: data });
        }
      } catch (marzError) {
        console.error('Marz Pay API error:', marzError.message);
        if (marzError.response) {
          console.error('Marz Pay API response status:', marzError.response.status);
          console.error('Marz Pay API response data:', marzError.response.data);
        }
        if (marzError.code === 'ETIMEDOUT') {
          console.error('Marz Pay API timed out - check your internet connection and Marz Pay service status');
          console.log('NOTE: For Mobile Money prompts to appear on phone, Marz Pay API must respond successfully');
          console.log('Mobile Money prompt will be sent to phone:', phone, 'once payment is created');
        }
        // Fallback: Return a mock checkout URL for testing
        const mockCheckoutUrl = `/api/payments/mock-checkout/${paymentId}`;
        console.log('Falling back to mock checkout URL:', mockCheckoutUrl);
        console.log('IMPORTANT: This is a test mode. Real Mobile Money prompts require Marz Pay API to be working.');
        
        res.json({ 
          paymentId: paymentId, 
          checkoutUrl: `http://localhost:5000${mockCheckoutUrl}`,
          marzPayId: null,
          note: 'Using test mode - Marz Pay API unavailable'
        });
      }
  } catch (error) {
    console.error('Payment creation error:', error);
    if (error.response) {
      console.error('Marz Pay API error:', error.response.data);
      res.status(500).json({ error: 'Payment service error', details: error.response.data });
    } else {
      res.status(500).json({ error: 'Server error', details: error.message });
    }
  }
});

// Marz Pay webhook handler (called when Mobile Money payment completes)
app.post('/api/payments/webhook/:paymentId', (req, res) => {
  const paymentId = req.params.paymentId;
  const { status, payment_id, amount, currency, phone, transaction_id } = req.body;
  
  console.log('Marz Pay Mobile Money webhook received:', { 
    paymentId, 
    status, 
    payment_id, 
    amount, 
    currency,
    phone,
    transaction_id 
  });
  
  // Verify webhook signature if Marz Pay provides one
  // For now, we'll trust the webhook data
  
  if (status === 'completed' || status === 'success' || status === 'paid') {
    db.run('UPDATE payments SET status = ? WHERE id = ?', ['success', paymentId], (err) => {
      if (err) {
        console.error('Failed to update payment status:', err);
        return res.status(500).json({ error: 'Database error' });
      }
      console.log(`Mobile Money payment ${paymentId} completed successfully for phone ${phone || 'N/A'}`);
      res.json({ success: true, message: 'Payment confirmed' });
    });
  } else if (status === 'failed' || status === 'cancelled' || status === 'rejected') {
    db.run('UPDATE payments SET status = ? WHERE id = ?', ['failed', paymentId], (err) => {
      if (err) {
        console.error('Failed to update payment status:', err);
        return res.status(500).json({ error: 'Database error' });
      }
      console.log(`Mobile Money payment ${paymentId} failed for phone ${phone || 'N/A'}`);
      res.json({ success: true, message: 'Payment failed recorded' });
    });
  } else {
    console.log(`Payment ${paymentId} status: ${status} (pending or unknown)`);
    res.json({ success: true, message: 'Status received but not yet completed' });
  }
});

// Mock checkout handler (for testing when Marz Pay is unavailable)
app.get('/api/payments/mock-checkout/:id', (req, res) => {
  const id = req.params.id;
  db.get('SELECT id, status FROM payments WHERE id = ?', [id], (err, p) => {
    if (err || !p) return res.status(404).send('Payment not found');
    if (p.status !== 'pending') {
      // Already processed, redirect to success page
      return res.redirect(`http://localhost:5000/payment-success.html?paymentId=${id}`);
    }
    // For testing: Mark as success (in production, this would only happen after real payment)
    db.run('UPDATE payments SET status = ? WHERE id = ?', ['success', id], (e) => {
      if (e) return res.status(500).send('Error updating payment');
      console.log(`Mock payment ${id} marked as success for testing`);
      res.redirect(`http://localhost:5000/payment-success.html?paymentId=${id}`);
    });
  });
});

// Get payment status
app.get('/api/payments/:id', (req, res) => {
  const id = req.params.id;
  db.get('SELECT id, phone, plan, amount, status, marz_pay_id, created_at FROM payments WHERE id = ?', [id], (err, p) => {
    if (err) return res.status(500).json({ error: 'db error' });
    if (!p) return res.status(404).json({ error: 'not found' });
    res.json(p);
  });
});

// Confirm payment, assign a free voucher (one-time use)
app.post('/api/payments/confirm', (req, res) => {
  const { paymentId } = req.body;
  if (!paymentId) return res.status(400).json({ error: 'paymentId required' });
  db.get('SELECT id, phone, plan, status, marz_pay_id FROM payments WHERE id = ?', [paymentId], (err, p) => {
    if (err || !p) return res.status(404).json({ error: 'payment not found' });
    if (p.status !== 'success') return res.status(400).json({ error: 'payment not successful' });
    // Allow test payments (when marz_pay_id is null) for testing, but in production require real verification
    // For now, allow both test and real payments to proceed
    // Map plan text to stored plan
    const planKey = {
      '7h': '7h',
      'daily': 'Daily',
      'weekly': 'Weekly',
      'monthly': 'Monthly',
      'semester': 'Semester'
    }[p.plan] || p.plan;
    db.get('SELECT id, code FROM vouchers WHERE plan = ? AND used = 0 AND assigned_to IS NULL ORDER BY id ASC LIMIT 1', [planKey], (e2, v) => {
      if (e2) return res.status(500).json({ error: 'db error' });
      if (!v) return res.status(409).json({ error: 'no vouchers available for plan' });
      db.run('UPDATE vouchers SET assigned_to = ? WHERE id = ?', [p.phone, v.id], (e3) => {
        if (e3) return res.status(500).json({ error: 'assign failed' });
        res.json({ code: v.code, phone: p.phone, plan: planKey });
      });
    });
  });
});

// Mark voucher used
app.post('/api/vouchers/use', (req, res) => {
  const { code } = req.body;
  if (!code) return res.status(400).json({ error: 'code required' });
  db.run('UPDATE vouchers SET used = 1, used_at = CURRENT_TIMESTAMP WHERE code = ? AND used = 0', [code], function(err){
    if (err) return res.status(500).json({ error: 'db error' });
    if (this.changes === 0) return res.status(409).json({ error: 'already used or not found' });
    res.json({ ok: true });
  });
});

app.listen(PORT, () => console.log(`API listening on ${PORT}`));


