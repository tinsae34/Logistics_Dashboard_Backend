# User Migration & Call Center Role Assignment

## Overview
This directory contains scripts to migrate user data from the orders collection to the merchant_users collection, including automatic call-center role assignment for specific users.

## Changes Made

### 1. Enhanced Migration Logic
- **Before**: Only migrated users from mini_app orders (sender_phone only)
- **After**: Migrates ALL users from orders collection (both senders and receivers)

### 2. Role Assignment
- Users are assigned roles based on their activity:
  - `sender`: Only sends orders
  - `receiver`: Only receives orders
  - `both`: Both sends and receives orders
  - `call-center`: Special role for specific users (Arsema, Eyu Degu)

### 3. Automatic Call Center Detection
Users with names matching "arsema" or "eyu degu" (case-insensitive) are automatically assigned the `call-center` role during migration.

## Scripts

### 1. Check Migration Status (Run this first!)
```bash
cd New_Backend
node scripts/checkMigrationStatus.js
```

This script:
- Shows total orders and unique phone numbers
- Displays current merchant_users statistics
- Calculates migration progress
- Identifies call-center users
- Finds unmigrated special users (Arsema, Eyu Degu)
- Provides actionable recommendations

### 2. Full Migration Script
```bash
cd New_Backend
node scripts/migrateMerchantUsers.js
```

This script:
- Extracts all users from orders collection (senders AND receivers)
- Creates merchant_users with appropriate roles
- Automatically assigns call-center role to Arsema and Eyu Degu
- Updates existing users if they need call-center role
- Skips users that already exist

### 2. Call Center Role Assignment Script
```bash
cd New_Backend
node scripts/assignCallCenterRole.js
```

This script:
- Searches for users by name (Arsema, Eyu Degu)
- Assigns them the call-center role
- Can be run independently to fix role assignments

### 3. API Endpoint Migration
The HR dashboard can also trigger migration via the UI:
- Click "Sync from Orders" button in User Management page
- Makes POST request to `/api/merchant-users/migrate-from-orders`

## Database Schema

### merchant_users Collection
```javascript
{
  _id: ObjectId,
  merchant_id: "MC-XXXXX",  // Auto-generated
  name: "User Name",
  phone: "+251912345678",
  role: "sender|receiver|both|call-center",
  created_at: Date,
  created_by: "migration_from_orders|hr|email",
  updated_at: Date,  // Optional
  updated_by: String  // Optional
}
```

## Frontend Updates

### User Management Dashboard
- Added "call-center" role option in:
  - User creation/edit modal
  - Role filter dropdown
  - Role badge display
- Added call-center user count in summary stats
- Color coding for call-center role badge

### Authorization
- Call-center users can access all HR endpoints
- Updated middleware: `authorize(["hr", "admin", "call-center"])`

## Deployment

### Backend
1. Ensure environment variables are set
2. Run migration script: `node scripts/migrateMerchantUsers.js`
3. Restart Node.js server

### Frontend
1. Build frontend: `npm run build`
2. Deploy updated bundle
3. Clear browser cache if needed

## Testing

### Test Migration
```bash
# Run migration script
node scripts/migrateMerchantUsers.js

# Check results
# Should see output like:
# ✅ Newly migrated merchant users: 150
# ✅ Updated to call-center: 2
# ✅ Existing users skipped: 50
```

### Test Call Center Assignment
```bash
# Run assignment script
node scripts/assignCallCenterRole.js

# Check results
# Should see users with "arsema" or "eyu degu" in name updated
```

### Test Dashboard
1. Login as HR/Admin user
2. Go to User Management page
3. Click "Sync from Orders"
4. Filter by "Call Center" role
5. Verify Arsema and Eyu Degu appear with call-center role

## Troubleshooting

### Issue: Migration doesn't find users
- Check MongoDB connection
- Verify orders collection exists and has data
- Check that sender_phone or receiver_phone fields exist

### Issue: Call center users not assigned
- Check name spelling (case-insensitive matching)
- Run `assignCallCenterRole.js` script manually
- Check user names in database for exact spelling

### Issue: Frontend not showing call-center option
- Clear browser cache
- Rebuild frontend
- Check that updated UserManagement.jsx is deployed

## Migration Statistics

Expected results from a typical migration:
- **Total orders scanned**: All orders in collection
- **Unique users extracted**: Based on unique phone numbers
- **New users created**: Users not already in merchant_users
- **Users updated to call-center**: Users matching Arsema/Eyu Degu
- **Existing users skipped**: Users already in collection

## Notes

- Migration is idempotent (safe to run multiple times)
- Existing users are not overwritten
- Call-center role takes priority over other roles during migration
- Phone numbers are used as unique identifiers
- First order date is used as user creation date
