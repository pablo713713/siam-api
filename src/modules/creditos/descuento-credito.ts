/**
 * Reparte un descuento (Bs) entre varios créditos en proporción a su saldo,
 * redondeando a centavos. La diferencia de redondeo va al crédito de mayor
 * saldo, así la suma de las partes es exactamente el descuento y ninguna parte
 * supera el saldo de su crédito.
 */
export function repartirDescuento(saldos: number[], descuento: number): number[] {
  const total = saldos.reduce((s, x) => s + x, 0);
  if (!(descuento > 0) || !(total > 0)) return saldos.map(() => 0);
  const centavos = Math.round(descuento * 100);
  const partes = saldos.map((s) => Math.floor((centavos * s) / total));
  const resto = centavos - partes.reduce((s, x) => s + x, 0);
  const mayor = saldos.indexOf(Math.max(...saldos));
  partes[mayor] += resto;
  return partes.map((c) => c / 100);
}
