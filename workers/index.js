/**
 * UNIFIED WORKER MANAGER
 * 
 * Initializes and coordinates background workers:
 * - LocationManager: Single source of truth for driver locations
 * 
 * NOTE: PresenceManager has been moved to Python backend for better architecture.
 * Python backend now owns driver online/offline status.
 */

const { LocationManager } = require("./locationManager");
const { getPubClient } = require("../config/redis");

let locationManager;

async function initializeWorkers(driversCol, io) {
    const redis = getPubClient();

    if (!redis) {
        console.warn("⚠️ Redis not available, workers will run in degraded mode");
    }

    // Initialize Location Manager only
    // PresenceManager is now in Python backend
    locationManager = new LocationManager(driversCol, io, redis);
    await locationManager.init();

    console.log("✅ Node.js workers initialized (LocationManager only)");
    console.log("ℹ️ PresenceManager is handled by Python backend");
}

function getLocationManager() {
    return locationManager;
}

// Deprecated: PresenceManager moved to Python
function getPresenceManager() {
    console.warn("⚠️ getPresenceManager() called but PresenceManager is now in Python backend");
    return null;
}

module.exports = {
    initializeWorkers,
    getLocationManager,
    getPresenceManager  // Kept for backward compatibility, returns null
};
