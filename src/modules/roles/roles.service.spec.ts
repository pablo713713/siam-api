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

describe('RolesService — roles del sistema', () => {
  it('no deja eliminar un rol del sistema', async () => {
    const { svc, guardado } = servicio({
      id: 1,
      nombre: 'Administrador',
      activo: true,
    });
    await expect(svc.remove(1)).rejects.toBeInstanceOf(BadRequestException);
    expect(guardado).toHaveLength(0);
  });

  it('sí deja eliminar un rol creado por el administrador', async () => {
    const { svc, guardado } = servicio({
      id: 9,
      nombre: 'Supervisor',
      activo: true,
    });
    await svc.remove(9);
    expect(guardado[0].activo).toBe(false);
  });

  it('marca cuáles son del sistema al listar', async () => {
    const repoRol = {
      find: jest.fn().mockResolvedValue([
        { id: 1, nombre: 'Administrador' },
        { id: 9, nombre: 'Supervisor' },
        { id: 3, nombre: 'Cuenta QR' },
      ]),
    } as unknown as Repository<SistemaRol>;
    const svc = new RolesService(repoRol, {} as Repository<SistemaUsuarioRol>);
    const lista = await svc.findAll();
    expect(lista.map((r) => [r.nombre, r.sistema])).toEqual([
      ['Administrador', true],
      ['Supervisor', false],
      ['Cuenta QR', true],
    ]);
  });
});
