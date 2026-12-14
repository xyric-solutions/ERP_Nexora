/** Sum entered quantities without floating-point rounding, at four-decimal precision. */
export function transferQuantityTotal(quantities: readonly string[]): string {
  let total = 0n;
  for (const quantity of quantities) {
    if (!/^\d{1,12}(\.\d{1,4})?$/.test(quantity)) return "—";
    const [whole = "0", fraction = ""] = quantity.split(".");
    total += BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, "0"));
  }
  const fraction = (total % 10000n).toString().padStart(4, "0").replace(/0+$/, "");
  return `${total / 10000n}${fraction ? `.${fraction}` : ""}`;
}
