# Node.js Backend Changes - PresenceManager Removed

## What Changed

Removed PresenceManager from Node.js backend since it's now handled by Python backend.

## Why?

Python backend is architecturally better positioned to handle driver presence:
- Directly receives heartbeats from driver apps
- Fewer network hops
- Lower latency
- Natural ownership of driver operations

## Files Modified

### 1. New_Backend/workers/index.js

**Removed**:
- PresenceManager initialization
- PresenceManager import

**Kept**:
- LocationManager (still needed for location tracking)
- getPresenceManager() function (returns null for backward compatibility)

```javascript
// OLD CODE (REMOVED)
const { PresenceManager } = require("./presenceManager");
presenceManager = new PresenceManager(driversCol, io);
await presenceManager.init();

// NEW CODE
// PresenceManager removed - handled by Python backend
// Only LocationManager remains
locationManager = new LocationManager(driversCol, io, redis);
await locationManager.init();
```

### 2. New_Backend/sockets/index.js

**Changed**:
- Removed PresenceManager import
- Deprecated driver presence socket handlers
- Handlers kept for backward compatibility but do nothing

```javascript
// OLD CODE (REMOVED)
const { getPresenceManager } = require("../workers");
const presenceManager = getPresenceManager();
await presenceManager.setDriverOnline(driverId);

// NEW CODE
socket.on("driver_online", async ({ driverId }) => {
  console.log(`⚠️ driver_online event received but presence is handled by Python backend`);
  // Python backend handles this now
});
```

### 3. New_Backend/workers/presenceManager.js

**Status**: Can be deleted (no longer used)

The file is deprecated and not imported anywhere. You can safely delete it after confirming the system works.

---

## What Node.js Backend Still Does

### ✅ Keeps Doing:

1. **LocationManager** - Manages driver location updates
   - Processes Redis Stream for location data
   - Batches MongoDB location writes
   - Broadcasts location updates to dashboard

2. **Internal Controller** - Receives status updates from Python
   - `/api/internal/driver-status-sync` - Receives driver status changes
   - `/api/internal/sync-availability` - Receives availability changes
   - Broadcasts to dashboard via Socket.IO

3. **Order Management** - Handles order operations
   - Order creation, updates, assignments
   - Driver notifications
   - Status tracking

4. **Dashboard Socket.IO** - Broadcasts to admin dashboard
   - Order updates
   - Driver status updates (from Python)
   - Location updates (from LocationManager)

### ❌ No Longer Does:

1. **Driver Presence Management** - Moved to Python
   - No Redis TTL key management
   - No heartbeat monitoring
   - No offline detection

2. **Driver Status Updates** - Moved to Python
   - No MongoDB driver status writes
   - Only receives updates from Python and broadcasts

---

## Data Flow

### Before (Node.js PresenceManager):
```
Driver App → Python Backend → Node.js Backend → Redis TTL
                                    ↓
                              PresenceManager
                                    ↓
                                MongoDB
                                    ↓
                                Dashboard
```

### After (Python PresenceManager):
```
Driver App → Python Backend → Redis TTL
                  ↓
            PresenceManager
                  ↓
            ┌─────┴─────┐
            ↓           ↓
        MongoDB    Node.js Backend
                        ↓
                    Dashboard
```

**Benefits**:
- Fewer network hops
- Lower latency
- Better architecture
- Python owns driver operations

---

## Internal API Endpoints (Still Active)

Node.js backend still receives notifications from Python:

### POST /api/internal/driver-status-sync
**Purpose**: Receive driver status updates from Python  
**Body**: `{ driver_id, is_online }`  
**Action**: Broadcasts to dashboard via Socket.IO

### POST /api/internal/sync-availability
**Purpose**: Receive driver availability updates from Python  
**Body**: `{ driver_id, is_available }`  
**Action**: Broadcasts to dashboard via Socket.IO

### POST /api/internal/driver-location
**Purpose**: Receive location updates from Python  
**Body**: `{ driver_id, latitude, longitude, timestamp }`  
**Action**: Publishes to Redis Stream for LocationManager

---

## Socket.IO Events

### Events Node.js Receives (Deprecated):

**driver_online** - Logs warning, does nothing  
**driver_heartbeat** - Does nothing  
**disconnect** - Does nothing

These events are kept for backward compatibility but Python handles the actual logic.

### Events Node.js Emits (Still Active):

**driver_status_updated** - Broadcasts driver online/offline status  
**driver_availability_updated** - Broadcasts driver availability  
**driver_location_updated** - Broadcasts driver location  
**order_created** - Broadcasts new orders  
**order_updated** - Broadcasts order updates

---

## Testing Checklist

### Verify Node.js Backend:

- [ ] Server starts without errors
- [ ] Logs show: "✅ Node.js workers initialized (LocationManager only)"
- [ ] Logs show: "ℹ️ PresenceManager is handled by Python backend"
- [ ] No errors about missing PresenceManager
- [ ] LocationManager still works (location updates on dashboard)

### Verify Integration:

- [ ] Python sends status updates → Node.js receives and broadcasts
- [ ] Dashboard shows driver online/offline correctly
- [ ] Dashboard shows driver locations correctly
- [ ] No duplicate status updates
- [ ] No errors in logs

### Verify Backward Compatibility:

- [ ] Old code calling getPresenceManager() doesn't crash
- [ ] Socket events (driver_online, etc.) don't cause errors
- [ ] System continues to work normally

---

## Deployment Steps

### 1. Deploy Node.js Backend
```bash
cd New_Backend
git pull
npm install  # If any dependencies changed
pm2 restart backend
```

### 2. Verify Logs
```bash
pm2 logs backend --lines 50

# Look for:
# ✅ Node.js workers initialized (LocationManager only)
# ℹ️ PresenceManager is handled by Python backend
# ✅ Location stream consumer started
```

### 3. Verify No Errors
```bash
pm2 logs backend | grep -i error
# Should see no PresenceManager-related errors
```

### 4. Test Dashboard
- Open dashboard
- Check driver status updates work
- Check location updates work
- Check order updates work

---

## Rollback

If issues occur, you can rollback:

### 1. Restore Old Code
```bash
git checkout HEAD~1 New_Backend/workers/index.js
git checkout HEAD~1 New_Backend/sockets/index.js
pm2 restart backend
```

### 2. Verify Old PresenceManager Runs
```bash
pm2 logs backend | grep "PresenceManager initialized"
```

---

## Cleanup (Optional)

After confirming everything works for 1-2 weeks:

### Delete Deprecated Files:
```bash
rm New_Backend/workers/presenceManager.js.deprecated
rm New_Backend/workers/heartbeatScheduler.js.deprecated
rm New_Backend/workers/presenceKeyspaceListener.js.deprecated
rm New_Backend/workers/locationSync.js.deprecated
rm New_Backend/workers/locationStreamConsumer.js.deprecated
```

### Update Documentation:
- Remove references to Node.js PresenceManager
- Update architecture diagrams
- Update API documentation

---

## Summary

✅ **Node.js PresenceManager removed**  
✅ **LocationManager still active** (handles location tracking)  
✅ **Internal API endpoints still active** (receive updates from Python)  
✅ **Socket.IO broadcasting still active** (sends updates to dashboard)  
✅ **Backward compatible** (old code doesn't crash)

Node.js backend now focuses on:
- Location tracking (LocationManager)
- Order management
- Dashboard broadcasting
- Receiving updates from Python

Python backend now owns:
- Driver presence (online/offline)
- Heartbeat monitoring
- Status updates
