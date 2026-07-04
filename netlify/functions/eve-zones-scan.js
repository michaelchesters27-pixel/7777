const { schedule } = require("@netlify/functions");
const { runScan } = require("./lib/eve-zones-core");

const scheduledHandler = async () => {
  try {
    const result = await runScan({ source: "scheduled" });
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (err) {
    console.error("EVE Zones scheduled scan failed:", err);
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: err.message || String(err) }) };
  }
};

// Staggered 2 minutes after EVE Bias: 02, 07, 12, 17, ...
exports.handler = schedule("2,7,12,17,22,27,32,37,42,47,52,57 * * * *", scheduledHandler);
