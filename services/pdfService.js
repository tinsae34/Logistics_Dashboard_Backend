const PDFDocument = require("pdfkit-table");

/**
 * Generate a simple PDF table with optional summary header.
 */
const generatePDF = async (res, title, headers, rows, fileName, summaryData = null) => {
  const doc = new PDFDocument({ margin: 30, size: "A4" });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename=${fileName}.pdf`);
  doc.pipe(res);

  doc.fontSize(16).font("Helvetica-Bold").text(title);
  doc.moveDown(0.5);

  if (summaryData) {
    doc.fontSize(11).font("Helvetica-Bold");
    Object.entries(summaryData).forEach(([label, value]) => {
      doc.text(`${label}: ${value}`);
    });
    doc.moveDown();
  }

  await doc.table(
    { headers, rows },
    {
      prepareHeader: () => doc.fontSize(8).font("Helvetica-Bold"),
      prepareRow: (row) => {
        const isTotal = row[0] === "TOTAL";
        doc.fontSize(8).font(isTotal ? "Helvetica-Bold" : "Helvetica");
      },
      padding: 3,
    }
  );

  doc.end();
};

/**
 * Generate a complex driver report PDF with summary + daily breakdown per driver.
 */
const generateComplexDriverPDF = async (res, days, summaryRows, breakdownData) => {
  const doc = new PDFDocument({ margin: 40, size: "A4" });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename=driver_report.pdf`);
  doc.pipe(res);

  doc.fontSize(16).font("Helvetica-Bold").text(`Successful Deliveries Report (Last ${days} Days)`);
  doc.moveDown();

  await doc.table(
    {
      headers: ["Driver", "100", "150", "200", "250", "300", "350", "400", "450", "Total", "Price", "Avg"],
      rows: summaryRows,
    },
    {
      prepareHeader: () => doc.fontSize(9).font("Helvetica-Bold"),
      prepareRow: (row) => doc.fontSize(8).font(row[0] === "TOTAL" ? "Helvetica-Bold" : "Helvetica"),
    }
  );

  doc.addPage();
  doc.fontSize(16).font("Helvetica-Bold").text("Daily Breakdown per Driver");
  doc.moveDown();

  for (const item of breakdownData) {
    doc.fontSize(12).font("Helvetica-Bold").fillColor("#2563eb").text(`Driver: ${item.driverName}`);
    doc.fillColor("black");
    doc.moveDown(0.5);

    await doc.table(
      { headers: ["Date", "Deliveries"], rows: item.rows },
      {
        prepareHeader: () => doc.fontSize(9).font("Helvetica-Bold"),
        prepareRow: () => doc.fontSize(8).font("Helvetica"),
      }
    );
    doc.moveDown();
  }

  doc.end();
};

/**
 * Generate the master registration analytics PDF.
 */
const generateMasterRegistrationPDF = async (res, days, summary, daily, drivers, locations) => {
  const doc = new PDFDocument({ margin: 40, size: "A4" });

  doc.on("error", (err) => {
    console.error("PDF stream error:", err);
  });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename=Master_Report.pdf`);
  doc.pipe(res);

  doc.fontSize(18).font("Helvetica-Bold").text(`📋 Registration Analytics Report (Last ${days} Days)`, { align: "center" });
  doc.moveDown();

  const safeTable = async (title, headers, rows, widths = []) => {
    doc.fontSize(14).font("Helvetica-Bold").fillColor("#1f2937").text(title);
    doc.moveDown(0.5);

    if (!rows || rows.length === 0) {
      doc.fontSize(10).font("Helvetica-Oblique").fillColor("gray").text("No data available for this section.");
      doc.moveDown();
      return;
    }

    const sanitizedRows = rows.map((row) => row.map((cell) => (cell === undefined || cell === null ? "-" : String(cell))));

    const tableConfig = { headers, rows: sanitizedRows };
    const tableOptions = {
      prepareHeader: () => doc.fontSize(10).font("Helvetica-Bold"),
      prepareRow: () => doc.fontSize(9).font("Helvetica"),
      columnSize: widths.length > 0 ? widths : undefined,
    };

    try {
      await doc.table(tableConfig, tableOptions);
    } catch (err) {
      console.error(`Error rendering table "${title}":`, err);
      doc.fontSize(10).fillColor("red").text("[Layout Error: Table too wide or data invalid]");
    }
    doc.moveDown();
  };

  try {
    await safeTable("Overall Summary", ["Metric", "Count"], summary, [300, 100]);
    await safeTable("Daily Registration Trends", ["Date", "Registrations"], daily, [250, 150]);

    if (doc.y > 500) doc.addPage();

    await safeTable("Driver Performance", ["Driver", "Total", "Successful", "Rate"], drivers, [200, 100, 100, 100]);
    await safeTable("Location Analysis (Top 20)", ["Location", "Registrations", "Percentage"], locations.slice(0, 20), [250, 125, 125]);

    doc.end();
  } catch (tableError) {
    console.error("Fatal PDF Logic Error:", tableError);
    if (!doc.closed) doc.end();
  }
};

module.exports = { generatePDF, generateComplexDriverPDF, generateMasterRegistrationPDF };
