# Next Steps - User Migration & Order ID Fix

## Current Status

✅ **COMPLETED:**
- Fix call-center roles script created (`fixCallCenterRoles.js`)
- Script added to package.json as `migration:fix-callcenter-roles`
- Order ID migration script optimized for large datasets
- Database index added for `order_id` field (unique, sparse)

⚠️ **PENDING - YOU NEED TO RUN:**

### 1. Fix Call-Center Users' Actual Roles

**Problem:** Users with username "callcenter" still have `role="call-center"` in database, but we need their actual roles (sender/receiver/both).

**Solution:**
```bash
cd New_Backend
npm run migration:fix-callcenter-roles
```

**What it does:**
- Finds all users with role="call-center"
- Analyzes their order history (sender_phone vs receiver_phone)
- Determines actual role based on activity
- Updates database with correct role
- Shows detailed progress for each user

### 2. Retry Order ID Migration (Now Optimized)

**Problem:** Previous attempt got stuck loading all orders at once.

**Solution:**
```bash
cd New_Backend
npm run orders:add-ids
```

**What changed:**
- Now processes in batches of 100 orders
- Shows progress updates after each batch
- Uses `countDocuments()` instead of loading all (much faster)
- Added database index on `order_id` field for faster queries

**Expected output:**
```
🔍 Checking orders without order_id...
📋 Found 1234 orders without order_id
📊 Starting from sequence 1
🔄 Processing 1234 orders in batches of 100...
   ✓ Updated 100/1234 orders (8%)
   ✓ Updated 200/1234 orders (16%)
   ...
🎉 Migration completed!
✅ Successfully updated: 1234 orders
```

## What These Fix

### Fix Call-Center Roles
- **Before:** callcenter users show role="call-center" (not useful)
- **After:** callcenter users show actual role (sender/receiver/both) based on order history
- **User ID prefix:** MC- for senders/both, CU- for receivers only

### Order ID Migration
- **Format:** `TO-0001`, `TO-0002`, etc. (minimized, 7 characters)
- **Sequential:** Based on order creation date
- **Unique:** Database index ensures no duplicates

## Verification

After running both scripts, verify in your HR dashboard:

1. **Call-center users:**
   - Go to User Management
   - Search for "callcenter"
   - Check role column shows "sender", "receiver", or "both" (not "call-center")

2. **Order IDs:**
   - Go to Orders Dashboard
   - Check that all orders have order_id in format `TO-XXXX`
   - Verify IDs are sequential and unique

## Troubleshooting

**If migration still hangs:**
- Restart your MongoDB connection
- Check if database index was created: `npm start` (it auto-creates on server start)
- Try running with smaller batch size (edit `addOrderIds.js` line 33: change 100 to 50)

**If call-center users still show wrong role:**
- Check if orders have correct phone numbers
- Verify phone number format matches between users and orders (with/without +251)
- Run migration status: `npm run migration:status`
