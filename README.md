# Elite Wifi - Hotspot Captive Portal

A modern hotspot captive portal system with integrated Mobile Money payment processing for MikroTik RouterOS.

## Features

- **Modern UI Design**: Beautiful dark theme with animated logo and gradient effects
- **Mobile Money Integration**: Seamless payment processing via Marz Pay API
- **Voucher Management**: Automated voucher assignment after successful payment
- **Multiple Plans**: 7 Hours, Daily, Weekly, Monthly, and Semester options
- **Phone Number Lookup**: Check last purchased voucher by phone number
- **One-Time Use Vouchers**: Secure voucher system preventing reuse

## Plans & Pricing

- **7 Hours**: UGX 1,000
- **Daily**: UGX 1,500
- **Weekly**: UGX 9,000
- **Monthly**: UGX 30,000
- **Semester**: UGX 90,000

## Setup

1. Install dependencies:
```bash
npm install
```

2. Start the server:
```bash
npm start
```

3. Upload vouchers:
```bash
curl -X POST http://localhost:5000/api/vouchers/upload \
  -H "Content-Type: application/json" \
  -d '{"plan": "Daily", "codes": "VOUCHER1\nVOUCHER2"}'
```

## Configuration

- Server runs on port 5000 by default
- Marz Pay API credentials configured in `server.js`
- Vouchers stored in SQLite database

## API Endpoints

- `POST /api/payments/create` - Create payment
- `POST /api/payments/confirm` - Confirm payment and assign voucher
- `GET /api/vouchers/last?phone=...` - Get last voucher by phone
- `POST /api/vouchers/upload` - Upload voucher codes

## License

Private - Elite Wifi

