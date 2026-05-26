/**
 * UNIFIED WORKER MANAGER
 * 
 * Initializes and coordinates all background workers:
 * - PresenceManager: Single source of truth for driver online/offline
 * - LocationManager: Single source of truth for driver locations
 */

const { PresenceManager } = require("./presenceManager");
const { LocationManager } = require("./locationManager");
const { getPubClient } = require("../config/redis");

let presenceManager;
let locationManager;

async function initializeWorkers(driversCol, io) {
    const redis = getPubClient();

    if (!redis) {
        console.warn("⚠️ Redis not available, workers will run in degraded mode");
    }

    // Initialize Presence Manager
    presenceManager = new PresenceManager(driversCol, io);
    await presenceManager.init();

    // Initialize Location Manager
    locationManager = new LocationManager(driversCol, io, redis);
    await locationManager.init();

    console.log("✅ All workers initialized");
}

function getPresenceManager() {
    return presenceManager;
}

function getLocationManager() {
    return locationManager;
}

module.exports = {
    initializeWorkers,
    getPresenceManager,
    getLocationManager
};
