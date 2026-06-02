/**
 * Socket.IO Message Batcher
 * Reduces Socket.IO messages by 70-90% by batching updates
 * 
 * Critical updates (order status) = No batching (instant)
 * Location updates = 2 second batching (smooth & efficient)
 * Driver status = 0.5 second batching (near real-time)
 */

class SocketBatcher {
    constructor(io) {
        this.io = io;

        // Batching configuration - optimized for call center operations
        this.config = {
            driverLocation: {
                interval: 250,         // 0.25 seconds - near real-time (4 updates/sec)
                maxBatchSize: 100      // Prevent memory issues
            },
            driverStatus: {
                interval: 250,         // 0.25 seconds - near real-time
                maxBatchSize: 50
            }
        };

        // Batch storage
        this.batches = {
            driverLocation: [],
            driverStatus: []
        };

        // Timer references
        this.timers = {};

        // Start batch processors
        this.startBatchProcessors();
    }

    /**
     * Add driver location update to batch
     * Call this instead of io.emit('driver_location_updated', data)
     */
    batchDriverLocation(data) {
        this.batches.driverLocation.push({
            ...data,
            timestamp: Date.now()
        });

        // Emergency flush if batch is too large
        if (this.batches.driverLocation.length >= this.config.driverLocation.maxBatchSize) {
            this.flushDriverLocations();
        }
    }

    /**
     * Add driver status update to batch
     * Call this instead of io.emit('driver_status_updated', data)
     */
    batchDriverStatus(data) {
        // Remove duplicate updates for same driver (keep only latest)
        const existingIndex = this.batches.driverStatus.findIndex(
            item => item.driver_id === data.driver_id
        );

        if (existingIndex !== -1) {
            // Update existing entry with latest data
            this.batches.driverStatus[existingIndex] = {
                ...data,
                timestamp: Date.now()
            };
        } else {
            // Add new entry
            this.batches.driverStatus.push({
                ...data,
                timestamp: Date.now()
            });
        }

        // Emergency flush if batch is too large
        if (this.batches.driverStatus.length >= this.config.driverStatus.maxBatchSize) {
            this.flushDriverStatus();
        }
    }

    /**
     * Emit order status updates INSTANTLY (no batching)
     * Critical for call center operations
     */
    emitOrderStatus(data) {
        this.io.to('admin_room').emit('order_status_updated', data);
    }

    /**
     * Emit order updates INSTANTLY (no batching)
     * Critical for call center operations
     */
    emitOrderUpdate(data) {
        this.io.to('admin_room').emit('order_updated', data);
    }

    /**
     * Emit new order alerts INSTANTLY (no batching)
     * Critical for call center operations
     */
    emitNewOrder(data) {
        this.io.to('admin_room').emit('order_created', data);
    }

    /**
     * Start batch processing timers
     */
    startBatchProcessors() {
        // Location batch processor - every 0.25 seconds (real-time mode)
        this.timers.driverLocation = setInterval(() => {
            this.flushDriverLocations();
        }, this.config.driverLocation.interval);

        // Status batch processor - every 0.25 seconds
        this.timers.driverStatus = setInterval(() => {
            this.flushDriverStatus();
        }, this.config.driverStatus.interval);

        console.log('✅ Socket batching initialized (Location: 0.25s, Status: 0.25s - Real-time mode)');
    }

    /**
     * Flush driver location batch
     */
    flushDriverLocations() {
        if (this.batches.driverLocation.length === 0) return;

        const batch = [...this.batches.driverLocation];
        this.batches.driverLocation = [];

        // Send batched update to admin dashboard
        this.io.to('admin_room').emit('driver_locations_batch', {
            updates: batch,
            count: batch.length,
            timestamp: Date.now()
        });

        console.log(`📍 Flushed ${batch.length} location updates`);
    }

    /**
     * Flush driver status batch
     */
    flushDriverStatus() {
        if (this.batches.driverStatus.length === 0) return;

        const batch = [...this.batches.driverStatus];
        this.batches.driverStatus = [];

        // Send individual status updates (can't batch these - need immediate dashboard response)
        // But we deduplicate and delay them slightly for efficiency
        batch.forEach(update => {
            this.io.to('admin_room').emit('driver_status_updated', update);
        });

        console.log(`👤 Flushed ${batch.length} status updates`);
    }

    /**
     * Force flush all batches (useful for shutdown)
     */
    flushAll() {
        this.flushDriverLocations();
        this.flushDriverStatus();
    }

    /**
     * Stop batch processors
     */
    stop() {
        Object.values(this.timers).forEach(timer => clearInterval(timer));
        this.flushAll();
        console.log('⏹️ Socket batching stopped');
    }
}

module.exports = SocketBatcher;
