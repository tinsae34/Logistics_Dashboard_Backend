 Tolo Delivery Backend
- A real-time delivery management backend built with Node.js, Express, Socket.IO, MongoDB, Redis, Firebase, and Python integration.
This system powers driver tracking, order management, analytics dashboards, SMS notifications, and real-time delivery coordination.

Tech Stack
- Node.js + Express – REST API server
- Socket.IO – Real-time communication (orders, drivers, status updates)
- MongoDB – Primary database (orders, drivers, users)
- Redis – Pub/Sub + driver location caching + socket scaling
- Firebase Admin SDK – Push notifications (FCM)
- AfroMessage API – SMS notifications
- PDFKit – Report generation (analytics PDFs)
- Python Worker Service – Driver app sync + background processing
- Axios – Internal service communication
   Architecture Overview
The backend follows a modular architecture:

- server.js        → Entry point
- app.js           → Express + Socket setup
- config/          → DB, Redis, Firebase
- controllers/     → Business logic
- routes/          → API routes
- services/        → External integrations (SMS, FCM, Redis, PDF)
- sockets/         → Real-time event handlers
- workers/         → Background jobs (Redis → Mongo sync)
- utils/           → Helpers & utilities
- models/          → DB collection access
  Features
  1, Order Management
- Create, update, delete deliveries
- Assign drivers to orders
- Status tracking (pending, accepted, delivered, successful, unsuccessful)
- Delivery type & pricing system
  2, Driver System
- Driver registration & management
- Online/offline status tracking
- Real-time location tracking (Socket + Redis)
- Wallet system (balance updates)
  3, Real-Time System
- Live order updates via Socket.IO
- Driver assignment notifications
- Real-time driver location broadcasting
- Redis-backed scaling support
  4, Analytics & Reports
- Daily, driver, and customer analytics
- PDF export system:
- Master report
- Daily report
- Driver performance report
- Customer activity report
  5, Notifications
- Firebase push notifications (FCM)
- SMS notifications via AfroMessage
- Telegram notifications for dispatch updates
  6, Python Integration
- External driver app service sync
- Order status sync
- Driver availability sync
- Internal API communication bridge
   Setup & Installation
1. Clone repository
   
git clone https://github.com/Tolo808/Dashboard_Backend.git
cd tolo-backend

3. Install dependencies
npm install
4. Environment variables
Create .env file:

PORT=5001
Mongodb
MONGO_URI=your_mongodb_uri
ORDERS_DB=your_orders_db
ORDERS_COL=orders
DRIVERS_DB=your_drivers_db
DRIVERS_COL=drivers

Redis
REDIS_URL=redis://...

Firebase
FIREBASE_KEY=your_firebase_json

sms
AFRO_TOKEN=your_token
AFRO_SENDER_ID=your_sender

telegram
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_CHAT_ID=your_chat_id

 Run the server
Development

npm run dev

Production

node server.js

 API Overview
 
Orders

POST   /api/create_delivery
GET    /api/deliveries
PUT    /api/update_delivery/:id
DELETE /api/delete_order/:id
POST   /api/assign_driver/:id

Drivers

GET    /api/drivers
POST   /api/drivers/add
PUT    /api/drivers/edit/:id
DELETE /api/drivers/:id
Wallet

POST /api/drivers/wallet/update
GET  /api/drivers/wallet/balance/:id
Analytics

GET /api/analytics/detailed
GET /api/export/master-report
GET /api/export/daily-report
GET /api/export/drivers-report
GET /api/export/customers-report
Internal (Python Service)

POST /api/internal/new_order_sync
POST /api/internal/driver-location
POST /api/internal/driver-status-sync
POST /api/status-sync

 Real-Time Events (Socket.IO)
 
Client → Server
join_driver
new_order
update_order
assign_driver
update_order_status
update_location
Server → Client
order_created
order_updated
order_status_updated
driver_location_updated
driver_new_order
wallet_updated

 Redis Architecture
 
Used for:
Driver location caching (driver:{id}:location)
Pub/Sub messaging (driver_location)
Socket scaling via Redis Adapter
15-second batch sync → MongoDB

 Performance Notes
 
MongoDB indexes applied for:
status filtering
driver assignment lookup
time-based sorting
Redis used to reduce DB write pressure
BulkWrite used for location sync optimization
Socket.IO scaled using Redis adapter
