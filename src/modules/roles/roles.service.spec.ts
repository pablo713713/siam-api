import { BadRequestException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { RolesService } from './roles.service';
import { SistemaRol } from './entities/sistema-rol.entity';
import { SistemaUsuarioRol } from './entities/sistema-usuario-rol.entity';

function servicio(rol: Partial<SistemaRol>) {
  const guardado: Partial<SistemaRol>[] = [];
  const repoRol = {
    findOne: jest.fn().mockResolvedValue({ ...rol }),
    save: jest.fn().mockImplementation((r: Partial<SistemaRol>) => {
      guardado.push(r);
      return Promise.resolve(r);
    }),
  } as unknown as Repository<SistemaRol>;
  const repoUsuarioRol = {} as Repository<SistemaUsuarioRol>;
  return { svc: new RolesService(repoRol, repoUsuarioRol), guardado };
}

describe('RolesService.update — solo la descripción', () => {
  const vendedor = {
    id: 3,
    nombre: 'Vendedor',
    descripcion: 'Vende',
    activo: true,
  };

  it('cambia la descripción', async () => {
    const { svc, guardado } = servicio(vendedor);
    const r = await svc.update(3, { descripcion: '  Registra ventas  ' });
    expect(r.descripcion).toBe('Registra ventas');
    expect(guardado[0].nombre).toBe('Vendedor');
  });

  it('rechaza cambiar el nombre', async () => {
    const { svc, guardado } = servicio(vendedor);
    await expect(
      svc.update(3, { nombre: 'Vendedores' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(guardado).toHaveLength(0);
  });

  it('acepta el mismo nombre (el formulario lo reenvía) y una descripción vacía la borra', async () => {
    const { svc } = servicio(vendedor);
    const r = await svc.update(3, { nombre: 'Vendedor', descripcion: '' });
    expect(r.nombre).toBe('Vendedor');
    expect(r.descripcion).toBeNull();
  });
});
