/**
 * Test report 2026-12-10 (issue 2): the chat's figures are read live from posted records, while
 * the role dashboards' tiles (CEO Executive Command Centre and the others) still show prototype
 * sample figures. Answers that a dashboard tile also shows say so, rather than leaving two
 * different numbers unexplained.
 */
export const dashboardSampleNote =
  "This is the live figure from posted records. The tiles on the role dashboards (such as the CEO Executive Command Centre) still show prototype sample figures, so they won't match it.";

/** Said when asked why a dashboard and the chat disagree. */
export const dashboardDifference =
  'The role dashboards (such as the CEO Executive Command Centre) still show prototype sample figures, so their tiles don\'t change with your records. The figures I give are read live from posted records in this company, so they are the ones to rely on. Ask "summarise the dashboard" for the live cash, receivables, payables, inventory and sales.';

/** "1,234" with grouped thousands; a decimal string keeps its fraction only when it isn't zero. */
export function grouped(value: number | string) {
  const [whole = "0", fraction = ""] = String(value).replace(/^-/, "").split(".");
  const sign = String(value).startsWith("-") ? "-" : "";
  const trimmed = fraction.replace(/0+$/, "");
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${trimmed ? `.${trimmed}` : ""}`;
}

/** "1,234,567.00": grouped thousands, the decimals kept exactly as given. */
export function groupedAmount(value: string) {
  const [whole = "0", fraction] = value.replace(/^-/, "").split(".");
  return `${value.startsWith("-") ? "-" : ""}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction ? `.${fraction}` : ""}`;
}
