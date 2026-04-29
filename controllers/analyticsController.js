const { collections } = require("../config/db");
const { getFilterDate, parseTimestamp } = require("../utils/time");
const { generatePDF, generateComplexDriverPDF, generateMasterRegistrationPDF } = require("../services/pdfService");

const getDetailedAnalytics = async (req, res) => {
  try {
    let sinceDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    }
    const endDate = req.query.endDate ? new Date(req.query.endDate) : new Date();

    const deliveries = await collections.ordersCol.find({}).toArray();
    const driversData = await collections.driversCol.find({}).toArray();

    const driverNameMap = {};
    driversData.forEach((dr) => { driverNameMap[dr._id.toString()] = dr.name || "Unnamed"; });

    const stats = {
      dailyCounts: {},
      statusCounts: { successful: 0, unsuccessful: 0, pending: 0 },
      typeCounts: { payable: 0, free: 0 },
      driverPerformance: {},
      totalUsers: 0,
      totalMoney: 0,
      birrCounts: { 100: 0, 150: 0, 200: 0, 250: 0, 300: 0, 350: 0, 400: 0, 450: 0 },
      customerStats: [],
    };

    const senderCounts = {};
    const receiverCounts = {};
    const uniqueSenders = new Set();

    deliveries.forEach((d) => {
      let ts = d.timestamp || d.createdAt;
      if (typeof ts === "string") ts = new Date(ts.replace(/-/g, "/"));
      if (!(ts instanceof Date) || isNaN(ts)) return;
      if (ts < sinceDate || ts > endDate) return;

      const status = (d.status || "pending").toLowerCase();
      const price = parseInt(d.price) || 0;
      const dType = (d.delivery_type || "payable").toLowerCase();

      const day = ts.toISOString().split("T")[0];
      stats.dailyCounts[day] = (stats.dailyCounts[day] || 0) + 1;

      if (stats.statusCounts.hasOwnProperty(status)) stats.statusCounts[status]++;
      if (dType === "free") stats.typeCounts.free++;
      else stats.typeCounts.payable++;

      if (status === "successful") {
        stats.totalMoney += price;
        if (stats.birrCounts.hasOwnProperty(price)) stats.birrCounts[price]++;
      }

      if (d.sender_phone) {
        uniqueSenders.add(d.sender_phone);
        if (!senderCounts[d.sender_phone]) senderCounts[d.sender_phone] = { sent: 0, location: d.pickup || "Unknown" };
        senderCounts[d.sender_phone].sent++;
      }
      if (d.receiver_phone) {
        if (!receiverCounts[d.receiver_phone]) receiverCounts[d.receiver_phone] = { received: 0, location: d.dropoff || "Unknown" };
        receiverCounts[d.receiver_phone].received++;
      }

      const driverId = d.assigned_driver_id ? d.assigned_driver_id.toString() : null;
      if (driverId) {
        const driverName = driverNameMap[driverId] || "Unknown";
        stats.driverPerformance[driverName] = (stats.driverPerformance[driverName] || 0) + 1;
      }
    });

    const allPhones = new Set([...Object.keys(senderCounts), ...Object.keys(receiverCounts)]);
    stats.customerStats = Array.from(allPhones)
      .map((phone) => {
        const s = senderCounts[phone] || { sent: 0, location: "Unknown" };
        const r = receiverCounts[phone] || { received: 0, location: "Unknown" };
        return { phone, location: s.location !== "Unknown" ? s.location : r.location, sent: s.sent, received: r.received, total: s.sent + r.received };
      })
      .sort((a, b) => b.total - a.total)
      .slice(0, 15);

    stats.totalUsers = uniqueSenders.size;
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

const exportMasterReport = async (req, res) => {
  try {
    let sinceDate, endDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
    }

    const deliveries = await collections.ordersCol.find({}).toArray();
    const driversData = await collections.driversCol.find({}).toArray();

    const driverMap = {};
    driversData.forEach((d) => (driverMap[d._id.toString()] = d.name || "Unnamed"));

    let totalRegistrations = 0;
    const dailyTrends = {};
    const serviceTypeCounts = { payable: 0, free: 0, unknown: 0 };
    const locationCounts = {};
    const driverSuccess = {};
    const birrCounts = { 100: 0, 150: 0, 200: 0, 250: 0, 300: 0, 350: 0, 400: 0, 450: 0 };

    deliveries.forEach((d) => {
      const tsDate = parseTimestamp(d.timestamp || d.createdAt);
      if (tsDate >= sinceDate && tsDate <= endDate) {
        totalRegistrations++;
        const dateStr = tsDate.toISOString().split("T")[0];
        dailyTrends[dateStr] = (dailyTrends[dateStr] || 0) + 1;

        const sType = (d.delivery_type || "unknown").toLowerCase();
        if (serviceTypeCounts.hasOwnProperty(sType)) serviceTypeCounts[sType]++;
        else serviceTypeCounts.unknown++;

        const loc = d.pickup || "Unknown";
        locationCounts[loc] = (locationCounts[loc] || 0) + 1;

        const dId = d.assigned_driver_id ? d.assigned_driver_id.toString() : null;
        if (dId) {
          if (!driverSuccess[dId]) driverSuccess[dId] = { total: 0, successful: 0 };
          driverSuccess[dId].total++;
          if (d.status === "successful") driverSuccess[dId].successful++;
        }

        if (d.status === "successful") {
          const price = parseInt(d.price);
          if (birrCounts.hasOwnProperty(price)) birrCounts[price]++;
        }
      }
    });

    const summaryRows = [
      ["Total Registrations", String(totalRegistrations)],
      ["Total Drivers", String(driversData.length)],
      ["Unique Locations", String(Object.keys(locationCounts).length)],
      ["Total Payable", String(serviceTypeCounts.payable)],
      ["Total Free", String(serviceTypeCounts.free)],
      ["Total 100 Br", String(birrCounts[100])], ["Total 150 Br", String(birrCounts[150])],
      ["Total 200 Br", String(birrCounts[200])], ["Total 250 Br", String(birrCounts[250])],
      ["Total 300 Br", String(birrCounts[300])], ["Total 350 Br", String(birrCounts[350])],
      ["Total 400 Br", String(birrCounts[400])], ["Total 450 Br", String(birrCounts[450])],
    ];

    const dailyRows = Object.entries(dailyTrends).sort((a, b) => a[0].localeCompare(b[0])).map(([date, count]) => [String(date), String(count)]);

    const driverRows = Object.entries(driverSuccess).map(([id, stats]) => {
      const rate = stats.total > 0 ? ((stats.successful / stats.total) * 100).toFixed(1) + "%" : "0.0%";
      return [String(driverMap[id] || "Unknown"), String(stats.total), String(stats.successful), rate];
    });

    const locationRows = Object.entries(locationCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([loc, count]) => {
        const perc = totalRegistrations > 0 ? ((count / totalRegistrations) * 100).toFixed(1) + "%" : "0.0%";
        return [String(loc), String(count), perc];
      });

    const days = parseInt(req.query.days) || 30;
    await generateMasterRegistrationPDF(res, days, summaryRows, dailyRows, driverRows, locationRows);
  } catch (err) {
    console.error(" Master PDF Route Error:", err);
    if (!res.headersSent) res.status(500).send("Error generating master report");
  }
};

const exportDailyReport = async (req, res) => {
  try {
    let sinceDate, endDate, displayRange;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
      displayRange = `${sinceDate.toLocaleDateString()} - ${endDate.toLocaleDateString()}`;
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
      displayRange = `Last ${days} Days`;
    }

    const orders = await collections.ordersCol.find({}).toArray();
    const dailyStats = {};
    let totalMoneyThisPeriod = 0;

    orders.forEach((o) => {
      const tsDate = parseTimestamp(o.timestamp || o.createdAt);
      if (tsDate >= sinceDate && tsDate <= endDate) {
        const day = tsDate.toISOString().split("T")[0];
        const status = (o.status || "pending").toLowerCase();
        const price = parseInt(o.price) || 0;

        if (!dailyStats[day]) {
          dailyStats[day] = {
            successful: 0, unsuccessful: 0,
            birr_100: 0, birr_150: 0, birr_200: 0, birr_250: 0,
            birr_300: 0, birr_350: 0, birr_400: 0, birr_450: 0,
            total_price: 0,
          };
        }

        if (status === "successful") {
          dailyStats[day].successful += 1;
          dailyStats[day].total_price += price;
          totalMoneyThisPeriod += price;
          if (dailyStats[day].hasOwnProperty(`birr_${price}`)) dailyStats[day][`birr_${price}`] += 1;
        } else if (status === "unsuccessful") {
          dailyStats[day].unsuccessful += 1;
        }
      }
    });

    const sortedDays = Object.keys(dailyStats).sort();
    const rows = sortedDays.map((day) => {
      const s = dailyStats[day];
      return [day, s.successful.toString(), s.unsuccessful.toString(),
        s.birr_100.toString(), s.birr_150.toString(), s.birr_200.toString(), s.birr_250.toString(),
        s.birr_300.toString(), s.birr_350.toString(), s.birr_400.toString(), s.birr_450.toString(),
        (s.successful + s.unsuccessful).toString(), `${s.total_price} Br`];
    });

    const totals = sortedDays.reduce((acc, day) => {
      const s = dailyStats[day];
      acc.s += s.successful; acc.u += s.unsuccessful;
      acc.b1 += s.birr_100; acc.b15 += s.birr_150;
      acc.b2 += s.birr_200; acc.b25 += s.birr_250;
      acc.b3 += s.birr_300; acc.b35 += s.birr_350;
      acc.b4 += s.birr_400; acc.b45 += s.birr_450;
      acc.tp += s.total_price;
      return acc;
    }, { s: 0, u: 0, b1: 0, b15: 0, b2: 0, b25: 0, b3: 0, b35: 0, b4: 0, b45: 0, tp: 0 });

    rows.push(["TOTAL", totals.s.toString(), totals.u.toString(),
      totals.b1.toString(), totals.b15.toString(), totals.b2.toString(), totals.b25.toString(),
      totals.b3.toString(), totals.b35.toString(), totals.b4.toString(), totals.b45.toString(),
      (totals.s + totals.u).toString(), `${totals.tp} Br`]);

    const summaryData = { "Total Money This Period": `${totalMoneyThisPeriod} Br`, "Report Range": displayRange, "Total Successful": totals.s };
    const headers = ["Date", "✔️", "❌", "100", "150", "200", "250", "300", "350", "400", "450", "Total", "Price"];

    await generatePDF(res, "Daily Registrations Report", headers, rows, `Daily_Report_${req.query.days || 30}d`, summaryData);
  } catch (err) {
    console.error(err);
    res.status(500).send("Daily PDF generation failed");
  }
};

const exportDriversReport = async (req, res) => {
  try {
    let sinceDate, endDate;
    if (req.query.startDate && req.query.endDate) {
      sinceDate = new Date(req.query.startDate);
      endDate = new Date(req.query.endDate);
    } else {
      const days = parseInt(req.query.days) || 30;
      sinceDate = getFilterDate(days);
      endDate = new Date();
    }

    const orders = await collections.ordersCol.find({}).toArray();
    const drivers = await collections.driversCol.find({}).toArray();

    const driverNameMap = {};
    drivers.forEach((d) => { if (d._id) driverNameMap[d._id.toString()] = d.name || "Unnamed"; });

    const driverStats = {};
    const dailyBreakdown = {};

    orders.forEach((o) => {
      const tsDate = parseTimestamp(o.timestamp || o.createdAt);
      const driverId = o.assigned_driver_id ? o.assigned_driver_id.toString() : null;

      if (tsDate >= sinceDate && tsDate <= endDate && (o.status || "").toLowerCase() === "successful" && driverId) {
        const price = parseInt(o.price) || 0;
        const dateStr = tsDate.toISOString().split("T")[0];

        if (!driverStats[driverId]) {
          driverStats[driverId] = {
            count: 0, total_price: 0,
            birr_100: 0, birr_150: 0, birr_200: 0, birr_250: 0,
            birr_300: 0, birr_350: 0, birr_400: 0, birr_450: 0,
          };
          dailyBreakdown[driverId] = {};
        }

        driverStats[driverId].count++;
        driverStats[driverId].total_price += price;
        if (driverStats[driverId].hasOwnProperty(`birr_${price}`)) driverStats[driverId][`birr_${price}`]++;
        dailyBreakdown[driverId][dateStr] = (dailyBreakdown[driverId][dateStr] || 0) + 1;
      }
    });

    const summaryRows = Object.keys(driverStats).map((id) => {
      const s = driverStats[id];
      return [
        driverNameMap[id] || "Unknown",
        s.birr_100.toString(), s.birr_150.toString(), s.birr_200.toString(), s.birr_250.toString(),
        s.birr_300.toString(), s.birr_350.toString(), s.birr_400.toString(), s.birr_450.toString(),
        s.count.toString(), `${s.total_price} Br`,
        (s.count / (parseInt(req.query.days) || 30)).toFixed(2),
      ];
    });

    if (summaryRows.length > 0) {
      const grand = Object.values(driverStats).reduce((acc, s) => {
        acc.b1 += s.birr_100; acc.b15 += s.birr_150; acc.b2 += s.birr_200; acc.b25 += s.birr_250;
        acc.b3 += s.birr_300; acc.b35 += s.birr_350; acc.b4 += s.birr_400; acc.b45 += s.birr_450;
        acc.cnt += s.count; acc.tp += s.total_price;
        return acc;
      }, { b1: 0, b15: 0, b2: 0, b25: 0, b3: 0, b35: 0, b4: 0, b45: 0, cnt: 0, tp: 0 });

      summaryRows.push([
        "TOTAL", grand.b1.toString(), grand.b15.toString(), grand.b2.toString(), grand.b25.toString(),
        grand.b3.toString(), grand.b35.toString(), grand.b4.toString(), grand.b45.toString(),
        grand.cnt.toString(), `${grand.tp} Br`, (grand.cnt / (parseInt(req.query.days) || 30)).toFixed(2),
      ]);
    }

    const breakdownData = Object.keys(dailyBreakdown).map((id) => {
      const dates = Object.entries(dailyBreakdown[id]).sort((a, b) => a[0].localeCompare(b[0])).map(([date, count]) => [date, count.toString()]);
      return { driverName: driverNameMap[id] || "Unknown", rows: dates };
    });

    const daysVal = parseInt(req.query.days) || 30;
    await generateComplexDriverPDF(res, daysVal, summaryRows, breakdownData);
  } catch (err) {
    console.error(" Driver Report Error:", err);
    res.status(500).send("Driver PDF failed: " + err.message);
  }
};

const exportCustomersReport = async (req, res) => {
  try {
    const deliveries = await collections.ordersCol.find({}).toArray();
    const senderCounts = {};
    const receiverCounts = {};

    deliveries.forEach((d) => {
      if (d.sender_phone) {
        if (!senderCounts[d.sender_phone]) senderCounts[d.sender_phone] = { sent: 0, location: d.pickup || "Unknown" };
        senderCounts[d.sender_phone].sent += 1;
        senderCounts[d.sender_phone].location = d.pickup || "Unknown";
      }
      if (d.receiver_phone) {
        if (!receiverCounts[d.receiver_phone]) receiverCounts[d.receiver_phone] = { received: 0, location: d.dropoff || "Unknown" };
        receiverCounts[d.receiver_phone].received += 1;
        receiverCounts[d.receiver_phone].location = d.dropoff || "Unknown";
      }
    });

    const allCustomersMap = {};
    Object.keys(senderCounts).forEach((phone) => {
      const data = senderCounts[phone];
      allCustomersMap[phone] = { phone, location: data.location, sent: data.sent, received: 0, total: data.sent };
    });
    Object.keys(receiverCounts).forEach((phone) => {
      const data = receiverCounts[phone];
      if (allCustomersMap[phone]) {
        allCustomersMap[phone].received = data.received;
        allCustomersMap[phone].total += data.received;
      } else {
        allCustomersMap[phone] = { phone, location: data.location, sent: 0, received: data.received, total: data.received };
      }
    });

    const sortedCustomers = Object.values(allCustomersMap).sort((a, b) => b.total - a.total);
    const headers = ["Phone", "Location", "Sent", "Received", "Total"];
    const rows = sortedCustomers.map((user) => [
      user.phone, user.location.toString().substring(0, 30),
      user.sent.toString(), user.received.toString(), user.total.toString(),
    ]);

    await generatePDF(res, "Most Active Users Report", headers, rows, "most_active_users");
  } catch (err) {
    console.error(" Error generating user PDF:", err);
    res.status(500).send("Error generating PDF: " + err.message);
  }
};

module.exports = { getDetailedAnalytics, exportMasterReport, exportDailyReport, exportDriversReport, exportCustomersReport };
