const { auditLog, sasraReports, accounts, loans, holdings, investmentProducts, members, nextId } = require("../data/store");

// SASRA prudential standards for deposit-taking SACCOs (Sacco Societies (Deposit-Taking
// Sacco Business) Regulations, 2010) as checked on this report:
//   core capital of at least KES 10 million
//   core capital of at least 10% of total assets
//   institutional capital of at least 8% of total assets
//   core capital of at least 8% of total deposits
//   liquid assets of at least 15% of savings deposits and other short-term liabilities
// The non-performing loan ratio is shown for information only: provisioning follows
// SASRA's loan classification rules, so no pass/fail threshold is applied here.
// Always confirm the current figures in SASRA's latest regulations and circulars.

const MIN_CORE_CAPITAL = 10000000;
const round2 = (n) => Math.round(n * 100) / 100;
const pct = (a, b) => (b > 0 ? round2((a / b) * 100) : null);

const FIELDS = [
  "core_capital", "institutional_capital", "total_assets", "total_deposits",
  "liquid_assets", "short_term_liabilities", "gross_loans", "non_performing_loans",
  "total_income", "total_expenditure",
];

function monthNow() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function computeRatios(i) {
  const checks = [
    { key: "core_capital_amount", label: "Core capital (minimum KES 10 million)", value: i.core_capital, minimum: MIN_CORE_CAPITAL, unit: "KES" },
    { key: "core_capital_to_assets", label: "Core capital to total assets", value: pct(i.core_capital, i.total_assets), minimum: 10, unit: "%" },
    { key: "institutional_capital_to_assets", label: "Institutional capital to total assets", value: pct(i.institutional_capital, i.total_assets), minimum: 8, unit: "%" },
    { key: "core_capital_to_deposits", label: "Core capital to total deposits", value: pct(i.core_capital, i.total_deposits), minimum: 8, unit: "%" },
    { key: "liquidity", label: "Liquid assets to savings deposits and short-term liabilities", value: pct(i.liquid_assets, i.short_term_liabilities), minimum: 15, unit: "%" },
  ].map((r) => ({ ...r, status: r.value !== null && r.value >= r.minimum ? "pass" : "fail" }));
  checks.push({
    key: "npl", label: "Non-performing loans to gross loans (for information)",
    value: pct(i.non_performing_loans, i.gross_loans), minimum: null, unit: "%", status: "info",
  });
  return checks;
}

function validateInputs(b) {
  const inputs = {};
  for (const f of FIELDS) {
    const n = Number(b[f]);
    if (b[f] === "" || b[f] === null || b[f] === undefined || !Number.isFinite(n) || n < 0) {
      return { error: `${f.replace(/_/g, " ")} must be a number that is zero or more` };
    }
    inputs[f] = Math.round(n * 100) / 100;
  }
  for (const f of ["total_assets", "total_deposits", "short_term_liabilities"]) {
    if (inputs[f] <= 0) return { error: `${f.replace(/_/g, " ")} must be greater than zero` };
  }
  if (inputs.institutional_capital > inputs.core_capital) return { error: "institutional capital cannot be more than core capital, because core capital includes it" };
  if (inputs.non_performing_loans > inputs.gross_loans) return { error: "non-performing loans cannot be more than gross loans" };
  if (inputs.liquid_assets > inputs.total_assets) return { error: "liquid assets cannot be more than total assets" };
  if (inputs.total_deposits > inputs.total_assets) return { error: "total deposits cannot be more than total assets" };
  return { inputs };
}

const csvCell = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvRow = (...cells) => cells.map(csvCell).join(",");

function reportToCsv(r) {
  if (!r.ratios) { // report made by an older version of the system
    return ["field,value", `report_id,${r.id}`, `period,${r.period}`,
      `capital_adequacy_ratio,${r.capital_adequacy_ratio}`, `liquidity_ratio,${r.liquidity_ratio}`,
      `npl_ratio,${r.npl_ratio}`, `generated_at,${r.generated_at}`, `submitted_at,${r.submitted_at || ""}`].join("\n");
  }
  const lines = [csvRow("section", "field", "value", "minimum", "status")];
  lines.push(csvRow("report", "report_id", r.id, "", ""));
  lines.push(csvRow("report", "period", r.period, "", ""));
  lines.push(csvRow("report", "generated_by", r.generated_by_name, "", ""));
  lines.push(csvRow("report", "generated_at", r.generated_at, "", ""));
  lines.push(csvRow("report", "submitted_at", r.submitted_at || "", "", r.submitted_at ? "submitted" : "draft"));
  lines.push(csvRow("report", "overall", r.summary.compliant ? "all standards met" : `${r.summary.failed} standard(s) not met`, "", r.summary.compliant ? "pass" : "fail"));
  for (const f of FIELDS) lines.push(csvRow("figures", f, r.inputs[f], "", ""));
  lines.push(csvRow("figures", "surplus_or_deficit", r.surplus, "", ""));
  for (const x of r.ratios) lines.push(csvRow("standards", x.label, x.value === null ? "n/a" : x.value, x.minimum === null ? "" : x.minimum, x.status));
  if (r.notes) lines.push(csvRow("notes", "notes", r.notes, "", ""));
  return lines.join("\n");
}

const latestReport = () =>
  sasraReports.filter((r) => r.ratios).sort((a, b) => b.generated_at.localeCompare(a.generated_at))[0] || null;

module.exports = [
  // What the system already knows, to pre-fill the report form
  {
    method: "GET",
    pattern: "/compliance/prefill",
    roles: ["officer"],
    handler: () => {
      const total_deposits = [...accounts.values()].filter((a) => a.type === "savings").reduce((s, a) => s + a.balance, 0);
      const gross_loans = [...loans.values()].filter((l) => l.status === "approved").reduce((s, l) => s + l.principal, 0);
      const investments = [...holdings.values()].reduce((s, h) => {
        const p = investmentProducts.get(h.product_id);
        return s + (p ? h.units * p.unit_price : 0);
      }, 0);
      const verified = [...members.values()].filter((m) => m.role === "member" && m.kyc_status === "verified").length;
      return { status: 200, body: { total_deposits, gross_loans, investments, members: verified, as_of: new Date().toISOString() }, audit: false };
    },
  },
  {
    method: "GET",
    pattern: "/compliance/ratios",
    roles: ["officer"],
    handler: () => ({ status: 200, body: { latest: latestReport() }, audit: false }),
  },
  {
    method: "GET",
    pattern: "/compliance/audit-log",
    roles: ["officer", "admin"],
    handler: (req) => {
      const limit = Number(req.query.limit) || 20;
      const page = auditLog.slice(-limit).reverse().map((e) => ({ ...e, actor_name: (members.get(e.actor_id) || {}).full_name || null }));
      return { status: 200, body: { entries: page, total: auditLog.length }, audit: false };
    },
  },
  {
    method: "POST",
    pattern: "/compliance/sasra-report/generate",
    roles: ["officer"],
    handler: (req) => {
      const b = req.body || {};
      const period = String(b.period || "");
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return { status: 400, body: { error: "period must be a month in the form YYYY-MM" } };
      if (period > monthNow()) return { status: 400, body: { error: "the reporting month cannot be in the future" } };
      const { inputs, error } = validateInputs(b);
      if (error) return { status: 422, body: { error: error.charAt(0).toUpperCase() + error.slice(1) } };

      const ratios = computeRatios(inputs);
      const failed = ratios.filter((r) => r.status === "fail").length;
      const report = {
        id: nextId("report"),
        period,
        inputs,
        ratios,
        summary: { passed: ratios.filter((r) => r.status === "pass").length, failed, compliant: failed === 0 },
        surplus: Math.round((inputs.total_income - inputs.total_expenditure) * 100) / 100,
        notes: String(b.notes || "").trim().slice(0, 300),
        generated_by: req.actor.id,
        generated_by_name: req.actor.full_name,
        generated_at: new Date().toISOString(),
        submitted_at: null,
        submitted_by: null,
      };
      sasraReports.push(report);
      return { status: 201, body: { report } };
    },
  },
  {
    method: "GET",
    pattern: "/compliance/sasra-reports",
    roles: ["officer"],
    handler: () => ({ status: 200, body: { reports: [...sasraReports].reverse() }, audit: false }),
  },
  {
    // Records that the return was sent to SASRA (the sending itself happens on SASRA's own portal)
    method: "POST",
    pattern: "/compliance/sasra-reports/:id/submit",
    roles: ["officer"],
    handler: (req) => {
      const report = sasraReports.find((r) => r.id === req.params.id);
      if (!report) return { status: 404, body: { error: "Report not found" } };
      if (report.submitted_at) return { status: 409, body: { error: "This report is already marked as submitted" } };
      report.submitted_at = new Date().toISOString();
      report.submitted_by = req.actor.id;
      return { status: 200, body: { report } };
    },
  },
  {
    method: "GET",
    pattern: "/compliance/sasra-reports/:id/download",
    roles: ["officer"],
    handler: (req) => {
      const report = sasraReports.find((r) => r.id === req.params.id);
      if (!report) return { status: 404, body: { error: "Report not found" } };
      return {
        status: 200, contentType: "text/csv",
        filename: `sasra-report-${report.period}.csv`,
        rawBody: reportToCsv(report),
      };
    },
  },
];
