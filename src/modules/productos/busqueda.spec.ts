import {
  filtroBusquedaProductos,
  MAX_PALABRAS_BUSQUEDA,
  patronLike,
} from './productos.service';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { RegistrarTipoCambioDto } from '../ventas/dto/registrar-tipo-cambio.dto';

describe('filtroBusquedaProductos', () => {
  it('exige cada palabra en la descripción o el código de fábrica', () => {
    const f = filtroBusquedaProductos('  oso   peluche ', 4);
    expect(f.params).toEqual(['%oso%', '%peluche%']);
    expect(f.sql).toContain('p.DESC_PRO LIKE @4');
    expect(f.sql).toContain('pp.COD_FAB LIKE @4');
    expect(f.sql).toContain('p.DESC_PRO LIKE @5');
    expect(f.sql).toContain(') AND (');
    expect(f.sql).toContain('CI_AI');
  });

  it('trata comillas y comodines como texto (BUG-F2.3)', () => {
    const f = filtroBusquedaProductos('"; DROP 100%', 0);
    expect(f.params).toEqual(['%";%', '%DROP%', '%100[%]%']);
    expect(f.sql).not.toContain('DROP');
  });

  it('sin palabras no filtra', () => {
    expect(filtroBusquedaProductos('   ', 0)).toEqual({
      sql: '1 = 1',
      params: [],
    });
    expect(filtroBusquedaProductos(undefined, 0).params).toEqual([]);
  });

  it(`usa como máximo ${MAX_PALABRAS_BUSQUEDA} palabras`, () => {
    const f = filtroBusquedaProductos('a b c d e f g h i j', 0);
    expect(f.params).toHaveLength(MAX_PALABRAS_BUSQUEDA);
  });
});

describe('patronLike', () => {
  it('trata %, _ y [ como texto literal', () => {
    expect(patronLike('100%')).toBe('%100[%]%');
    expect(patronLike('a_b[')).toBe('%a[_]b[[]%');
    expect(patronLike('340106/welmet')).toBe('%340106/welmet%');
  });
});

describe('RegistrarTipoCambioDto (BUG-F13.3)', () => {
  const errores = (tipo_cambio: unknown) =>
    validateSync(plainToInstance(RegistrarTipoCambioDto, { tipo_cambio }))
      .length;
  it('rechaza 0, negativos, texto y valores absurdos', () => {
    expect(errores(0)).toBeGreaterThan(0);
    expect(errores(-5)).toBeGreaterThan(0);
    expect(errores('abc')).toBeGreaterThan(0);
    expect(errores(1000)).toBeGreaterThan(0);
  });
  it('acepta un valor válido, también como texto numérico', () => {
    expect(errores(9.96)).toBe(0);
    expect(errores('6.96')).toBe(0);
  });
});

import { calcularTipoTraspaso } from './productos.service';

// Almacenes con "Traspaso interno" marcado (configuración de ejemplo: la real la
// maneja el Administrador en Administración → Almacenes)
const TIENDA = [
  '00006',
  '00011',
  '00012',
  '00013',
  '00014',
  '00015',
  '00016',
  '00017',
  '00018',
  '00101',
  '01000',
];

describe('calcularTipoTraspaso', () => {
  it('de cualquier almacén a MOTOR ZONE es salida a venta (doble firma)', () => {
    expect(calcularTipoTraspaso('00012', '00011', TIENDA)).toBe('SALIDA_VENTA');
    expect(calcularTipoTraspaso('00006', '00011', TIENDA)).toBe('SALIDA_VENTA');
  });
  it('a MOTOR ZONE marcado como reposición es ingreso a tienda', () => {
    expect(calcularTipoTraspaso('00015', '00011', TIENDA, true)).toBe(
      'INGRESO_TIENDA',
    );
  });
  it('de un almacén fuera de la tienda a otro de la tienda es ingreso a tienda', () => {
    expect(calcularTipoTraspaso('00005', '00012', TIENDA)).toBe(
      'INGRESO_TIENDA',
    );
  });
  it('el resto es entre almacenes', () => {
    expect(calcularTipoTraspaso('00012', '00006', TIENDA)).toBe(
      'ENTRE_ALMACENES',
    );
    expect(calcularTipoTraspaso('00011', '00013', TIENDA)).toBe(
      'ENTRE_ALMACENES',
    );
  });
  it('la tienda sale de la configuración, no de una lista fija', () => {
    // Si el Administrador desmarca 00012, deja de contar como tienda
    const sinDeposito = TIENDA.filter((c) => c !== '00012');
    expect(calcularTipoTraspaso('00012', '00013', sinDeposito)).toBe(
      'INGRESO_TIENDA',
    );
    expect(calcularTipoTraspaso('00012', '00013', TIENDA)).toBe(
      'ENTRE_ALMACENES',
    );
  });
});
