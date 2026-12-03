import { repartirDescuento } from './descuento-credito';

describe('repartirDescuento', () => {
  it('reparte en proporción al saldo y suma exactamente el descuento', () => {
    const partes = repartirDescuento([300, 700], 100);
    expect(partes).toEqual([30, 70]);
  });

  it('el redondeo no pierde ni agrega centavos', () => {
    const partes = repartirDescuento([100, 100, 100], 100);
    expect(Math.round(partes.reduce((s, x) => s + x, 0) * 100)).toBe(10000);
    expect(partes.every((p) => p >= 33.33 && p <= 33.34)).toBe(true);
  });

  it('sin descuento todo es 0', () => {
    expect(repartirDescuento([50, 80], 0)).toEqual([0, 0]);
  });

  it('ninguna parte supera su saldo', () => {
    const saldos = [0.5, 999.5];
    const partes = repartirDescuento(saldos, 999.99);
    partes.forEach((p, i) => expect(p).toBeLessThanOrEqual(saldos[i]));
  });
});
