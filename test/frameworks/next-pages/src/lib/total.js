export function total(prices) {
  const end = performance.now() + 150;
  while (performance.now() < end);
  return prices.reduce((sum, price) => sum + price, 0);
}
