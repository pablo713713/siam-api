import { empresaHabilitada } from './empresas-habilitadas';

describe('empresaHabilitada', () => {
  const original = process.env.EMPRESAS_HABILITADAS;
  afterEach(() => {
    process.env.EMPRESAS_HABILITADAS = original;
  });

  it('por defecto solo la 001', () => {
    delete process.env.EMPRESAS_HABILITADAS;
    expect(empresaHabilitada('001')).toBe(true);
    expect(empresaHabilitada('002')).toBe(false);
    expect(empresaHabilitada(undefined)).toBe(false);
  });

  it('se puede ampliar por .env', () => {
    process.env.EMPRESAS_HABILITADAS = '001, 002';
    expect(empresaHabilitada('002')).toBe(true);
    expect(empresaHabilitada('101')).toBe(false);
  });
});
