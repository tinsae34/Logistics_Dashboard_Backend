const { collections } = require("../config/db");
const { safeObjectId } = require("../utils/helpers");
const { sendSms } = require("../services/smsService");

const sendDriverSms = async (req, res) => {
  try {
    const { delivery_id } = req.body;
    if (!delivery_id) return res.status(400).json({ success: false, error: "Missing delivery_id" });

    const delivery = await collections.ordersCol.findOne({ _id: safeObjectId(delivery_id) });
    if (!delivery || !delivery.assigned_driver_id)
      return res.status(400).json({ success: false, error: "No driver assigned" });

    const driver = await collections.driversCol.findOne({ _id: safeObjectId(delivery.assigned_driver_id) });
    if (!driver || !driver.phone)
      return res.status(400).json({ success: false, error: "Driver phone number not found" });

    const pickup = delivery.pickup || "N/A";
    const dropoff = delivery.dropoff || "N/A";
    const senderPhone = delivery.sender_phone || "N/A";
    const receiverPhone = delivery.receiver_phone || "N/A";
    const item = delivery.item_description || "N/A";
    const price = delivery.price || "N/A";
    const collectFrom = delivery.payment_from_sender_or_receiver || "N/A";
    const quantity = delivery.quantity || 1;

    const messageDriver =
      `New Delivery Order\nPickup (Sender): ${pickup} (${senderPhone})\nDrop (Receiver): ${dropoff} (${receiverPhone})\nItems: ${item} (${price})\n Quantity: ${quantity}\n Payment Collect from: ${collectFrom}`;

    const sent = await sendSms(driver.phone, messageDriver);
    if (!sent) throw new Error("AfroMessage failed");

    res.json({ success: true, message: "Driver notified successfully" });
  } catch (err) {
    console.error(" Error sending Driver SMS:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

const sendCustomerSms = async (req, res) => {
  try {
    const { delivery_id } = req.body;
    if (!delivery_id) return res.status(400).json({ success: false, error: "Missing delivery_id" });

    const delivery = await collections.ordersCol.findOne({ _id: safeObjectId(delivery_id) });
    if (!delivery) return res.status(404).json({ success: false, error: "Order not found" });

    const driver = delivery.assigned_driver_id
      ? await collections.driversCol.findOne({ _id: safeObjectId(delivery.assigned_driver_id) })
      : null;

    const pickup = delivery.pickup || "N/A";
    const dropoff = delivery.dropoff || "N/A";
    const senderPhone = delivery.sender_phone || "N/A";
    const receiverPhone = delivery.receiver_phone || "N/A";
    const item = delivery.item_description || "N/A";
    const price = delivery.price || "N/A";
    const quantity = delivery.quantity || 1;

    const messageCustomer =
      `New Delivery Order / አዲስ ትዕዛዝ\nLocation: ${pickup} to ${dropoff}\nItems: ${item} (${price})\n Quantity: ${quantity}\n Driver: ${driver ? driver.name : "N/A"} - ${driver ? driver.phone : "N/A"} (${driver ? driver.vehicle_plate : "N/A"})\nTolo Delivery`;

    if (senderPhone && senderPhone !== "N/A") await sendSms(senderPhone, messageCustomer);
    if (receiverPhone && receiverPhone !== "N/A") await sendSms(receiverPhone, messageCustomer);

    res.json({ success: true, message: "Customer notified successfully" });
  } catch (err) {
    console.error(" Error sending Customer SMS:", err);
    res.status(500).json({ success: false, error: err.message });
  }
};

module.exports = { sendDriverSms, sendCustomerSms };
