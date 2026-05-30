const { registerSocketHandlers } = require("./index");
const { collections } = require("../config/db");

// Mock dependencies
jest.mock("../config/db");
jest.mock("../config/redis");
jest.mock("../utils/helpers", () => ({
    safeObjectId: jest.fn((id) => {
        if (!id || typeof id !== "string") return null;
        // Simple mock - return the id as-is for valid strings
        return id.length === 24 ? id : null;
    }),
    broadcastUpdate: jest.fn(),
    emitStatusUpdate: jest.fn(),
}));

describe("Socket Handlers - broadcast_to_nearby", () => {
    let io;
    let socket;
    let mockOrdersCol;

    beforeEach(() => {
        // Reset mocks
        jest.clearAllMocks();

        // Mock Socket.IO server
        io = {
            use: jest.fn((middleware) => middleware),
            on: jest.fn(),
            to: jest.fn(() => ({
                emit: jest.fn(),
            })),
        };

        // Mock socket client
        socket = {
            id: "test-socket-id",
            user: { email: "test@example.com", role: "admin" },
            handshake: {
                auth: { token: "valid-token" },
                headers: {},
            },
            join: jest.fn(),
            on: jest.fn(),
        };

        // Mock collections
        mockOrdersCol = {
            findOne: jest.fn(),
            updateOne: jest.fn(),
            findOneAndUpdate: jest.fn(),
        };

        collections.ordersCol = mockOrdersCol;
        collections.driversCol = { findOne: jest.fn() };
    });

    test("should update order document with broadcast metadata", async () => {
        const orderId = "507f191e810c19729de860ea";
        const driverIds = ["driver1", "driver2", "driver3"];
        const mockOrder = {
            _id: orderId,
            status: "pending",
            pickup: "Location A",
        };

        mockOrdersCol.findOne.mockResolvedValue(mockOrder);
        mockOrdersCol.updateOne.mockResolvedValue({ modifiedCount: 1 });

        // Register handlers
        registerSocketHandlers(io);

        // Get the connection handler
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];

        expect(connectionHandler).toBeDefined();

        // Simulate connection
        await connectionHandler(socket);

        // Get the broadcast_to_nearby handler
        const broadcastHandler = socket.on.mock.calls.find(
            (call) => call[0] === "broadcast_to_nearby"
        )?.[1];

        expect(broadcastHandler).toBeDefined();

        // Mock acknowledgment callback
        const ack = jest.fn();

        // Call the handler
        await broadcastHandler(
            { order_id: orderId, driver_ids: driverIds },
            ack
        );

        // Verify order was fetched
        expect(mockOrdersCol.findOne).toHaveBeenCalledWith({ _id: orderId });

        // Verify order was updated with broadcast metadata
        expect(mockOrdersCol.updateOne).toHaveBeenCalledWith(
            { _id: orderId },
            {
                $set: {
                    broadcast_at: expect.any(String),
                    broadcast_driver_ids: driverIds,
                    broadcast_expired: false,
                },
            }
        );

        // Verify acknowledgment was called with success
        expect(ack).toHaveBeenCalledWith({
            success: true,
            broadcast_at: expect.any(String),
        });
    });

    test("should emit order_broadcast event to admin_room", async () => {
        const orderId = "507f191e810c19729de860ea";
        const driverIds = ["driver1", "driver2"];
        const mockOrder = { _id: orderId, status: "pending" };

        mockOrdersCol.findOne.mockResolvedValue(mockOrder);
        mockOrdersCol.updateOne.mockResolvedValue({ modifiedCount: 1 });

        const mockEmit = jest.fn();
        io.to = jest.fn(() => ({ emit: mockEmit }));

        registerSocketHandlers(io);
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];
        await connectionHandler(socket);

        const broadcastHandler = socket.on.mock.calls.find(
            (call) => call[0] === "broadcast_to_nearby"
        )?.[1];

        const ack = jest.fn();
        await broadcastHandler(
            { order_id: orderId, driver_ids: driverIds },
            ack
        );

        // Verify order_broadcast event was emitted to admin_room
        expect(io.to).toHaveBeenCalledWith("admin_room");
        expect(mockEmit).toHaveBeenCalledWith("order_broadcast", {
            order_id: orderId,
            driver_ids: driverIds,
            broadcast_at: expect.any(String),
        });
    });

    test("should emit driver_new_order event to each driver", async () => {
        const orderId = "507f191e810c19729de860ea";
        const driverIds = ["driver1", "driver2", "driver3"];
        const mockOrder = {
            _id: orderId,
            status: "pending",
            pickup: "Location A",
        };

        mockOrdersCol.findOne.mockResolvedValue(mockOrder);
        mockOrdersCol.updateOne.mockResolvedValue({ modifiedCount: 1 });

        const mockEmit = jest.fn();
        const toMock = jest.fn(() => ({ emit: mockEmit }));
        io.to = toMock;

        registerSocketHandlers(io);
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];
        await connectionHandler(socket);

        const broadcastHandler = socket.on.mock.calls.find(
            (call) => call[0] === "broadcast_to_nearby"
        )?.[1];

        const ack = jest.fn();
        await broadcastHandler(
            { order_id: orderId, driver_ids: driverIds },
            ack
        );

        // Verify driver_new_order was emitted to each driver
        driverIds.forEach((driverId) => {
            expect(toMock).toHaveBeenCalledWith(driverId);
        });

        // Count how many times driver_new_order was emitted (once per driver + once for admin_room)
        const driverNewOrderCalls = mockEmit.mock.calls.filter(
            (call) => call[0] === "driver_new_order"
        );
        expect(driverNewOrderCalls.length).toBe(driverIds.length);
    });

    test("should return error for invalid order ID", async () => {
        const invalidOrderId = "invalid";
        const driverIds = ["driver1", "driver2"];

        registerSocketHandlers(io);
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];
        await connectionHandler(socket);

        const broadcastHandler = socket.on.mock.calls.find(
            (call) => call[0] === "broadcast_to_nearby"
        )?.[1];

        const ack = jest.fn();
        await broadcastHandler(
            { order_id: invalidOrderId, driver_ids: driverIds },
            ack
        );

        // Verify error response
        expect(ack).toHaveBeenCalledWith({
            success: false,
            error: "Invalid order ID",
        });

        // Verify no database operations were performed
        expect(mockOrdersCol.findOne).not.toHaveBeenCalled();
        expect(mockOrdersCol.updateOne).not.toHaveBeenCalled();
    });

    test("should return error for empty driver_ids array", async () => {
        const orderId = "507f191e810c19729de860ea";
        const emptyDriverIds = [];

        registerSocketHandlers(io);
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];
        await connectionHandler(socket);

        const broadcastHandler = socket.on.mock.calls.find(
            (call) => call[0] === "broadcast_to_nearby"
        )?.[1];

        const ack = jest.fn();
        await broadcastHandler(
            { order_id: orderId, driver_ids: emptyDriverIds },
            ack
        );

        // Verify error response
        expect(ack).toHaveBeenCalledWith({
            success: false,
            error: "Invalid or empty driver_ids array",
        });

        // Verify no database operations were performed
        expect(mockOrdersCol.findOne).not.toHaveBeenCalled();
        expect(mockOrdersCol.updateOne).not.toHaveBeenCalled();
    });

    test("should return error for non-existent order", async () => {
        const orderId = "507f191e810c19729de860ea";
        const driverIds = ["driver1", "driver2"];

        mockOrdersCol.findOne.mockResolvedValue(null);

        registerSocketHandlers(io);
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];
        await connectionHandler(socket);

        const broadcastHandler = socket.on.mock.calls.find(
            (call) => call[0] === "broadcast_to_nearby"
        )?.[1];

        const ack = jest.fn();
        await broadcastHandler(
            { order_id: orderId, driver_ids: driverIds },
            ack
        );

        // Verify error response
        expect(ack).toHaveBeenCalledWith({
            success: false,
            error: "Order not found",
        });

        // Verify order was queried but not updated
        expect(mockOrdersCol.findOne).toHaveBeenCalledWith({ _id: orderId });
        expect(mockOrdersCol.updateOne).not.toHaveBeenCalled();
    });
});

describe("Socket Handlers - update_order_status enhancements", () => {
    let io;
    let socket;
    let mockOrdersCol;

    beforeEach(() => {
        jest.clearAllMocks();

        io = {
            use: jest.fn((middleware) => middleware),
            on: jest.fn(),
            to: jest.fn(() => ({
                emit: jest.fn(),
            })),
        };

        socket = {
            id: "test-socket-id",
            user: { email: "test@example.com", role: "admin" },
            handshake: {
                auth: { token: "valid-token" },
                headers: {},
            },
            join: jest.fn(),
            on: jest.fn(),
        };

        mockOrdersCol = {
            findOne: jest.fn(),
            updateOne: jest.fn(),
            findOneAndUpdate: jest.fn(),
        };

        collections.ordersCol = mockOrdersCol;
        collections.driversCol = { findOne: jest.fn() };
    });

    test("should emit order_accepted event when status is accepted", async () => {
        const orderId = "507f191e810c19729de860ea";
        const driverId = "driver123";
        const mockUpdatedOrder = {
            _id: orderId,
            status: "accepted",
            assigned_driver_id: driverId,
            accepted_at: new Date().toISOString(),
        };

        mockOrdersCol.findOneAndUpdate.mockResolvedValue({
            value: mockUpdatedOrder,
        });

        const mockEmit = jest.fn();
        io.to = jest.fn(() => ({ emit: mockEmit }));

        registerSocketHandlers(io);
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];
        await connectionHandler(socket);

        const updateStatusHandler = socket.on.mock.calls.find(
            (call) => call[0] === "update_order_status"
        )?.[1];

        const ack = jest.fn();
        await updateStatusHandler(
            { order_id: orderId, status: "accepted" },
            ack
        );

        // Verify order_accepted event was emitted
        expect(mockEmit).toHaveBeenCalledWith("order_accepted", {
            order_id: orderId,
            driver_id: driverId,
            accepted_at: expect.any(String),
        });
    });

    test("should include driver_id in order_status_updated event", async () => {
        const orderId = "507f191e810c19729de860ea";
        const driverId = "driver123";
        const mockUpdatedOrder = {
            _id: orderId,
            status: "delivered",
            assigned_driver_id: driverId,
            completed_at: new Date().toISOString(),
        };

        mockOrdersCol.findOneAndUpdate.mockResolvedValue({
            value: mockUpdatedOrder,
        });

        const mockEmit = jest.fn();
        io.to = jest.fn(() => ({ emit: mockEmit }));

        registerSocketHandlers(io);
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];
        await connectionHandler(socket);

        const updateStatusHandler = socket.on.mock.calls.find(
            (call) => call[0] === "update_order_status"
        )?.[1];

        const ack = jest.fn();
        await updateStatusHandler(
            { order_id: orderId, status: "delivered" },
            ack
        );

        // Verify order_status_updated includes driver_id
        const statusUpdateCall = mockEmit.mock.calls.find(
            (call) => call[0] === "order_status_updated"
        );
        expect(statusUpdateCall).toBeDefined();
        expect(statusUpdateCall[1]).toMatchObject({
            order_id: orderId,
            status: "delivered",
            driver_id: driverId,
        });
    });

    test("should not emit order_accepted for non-accepted statuses", async () => {
        const orderId = "507f191e810c19729de860ea";
        const driverId = "driver123";
        const mockUpdatedOrder = {
            _id: orderId,
            status: "delivered",
            assigned_driver_id: driverId,
            completed_at: new Date().toISOString(),
        };

        mockOrdersCol.findOneAndUpdate.mockResolvedValue({
            value: mockUpdatedOrder,
        });

        const mockEmit = jest.fn();
        io.to = jest.fn(() => ({ emit: mockEmit }));

        registerSocketHandlers(io);
        const connectionHandler = io.on.mock.calls.find(
            (call) => call[0] === "connection"
        )?.[1];
        await connectionHandler(socket);

        const updateStatusHandler = socket.on.mock.calls.find(
            (call) => call[0] === "update_order_status"
        )?.[1];

        const ack = jest.fn();
        await updateStatusHandler(
            { order_id: orderId, status: "delivered" },
            ack
        );

        // Verify order_accepted was NOT emitted
        const acceptedCalls = mockEmit.mock.calls.filter(
            (call) => call[0] === "order_accepted"
        );
        expect(acceptedCalls.length).toBe(0);
    });
});
