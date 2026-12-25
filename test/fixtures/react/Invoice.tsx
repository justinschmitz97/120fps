function total(amount: number) {
  const end = performance.now() + 150;
  while (performance.now() < end);
  return amount;
}

export default function Invoice({ amount }: { amount: number }) {
  return <p>Total: {total(amount)}</p>;
}
