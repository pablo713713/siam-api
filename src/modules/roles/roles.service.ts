import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SistemaRol } from './entities/sistema-rol.entity';
import { SistemaUsuarioRol } from './entities/sistema-usuario-rol.entity';
import { CreateRolDto } from './dto/create-rol.dto';
import { UpdateRolDto } from './dto/update-rol.dto';
import { AsignarRolDto } from './dto/asignar-rol.dto';
import { esRolDelSistema } from './roles-sistema';

@Injectable()
export class RolesService {
  constructor(
    @InjectRepository(SistemaRol)
    private readonly rolRepository: Repository<SistemaRol>,
    @InjectRepository(SistemaUsuarioRol)
    private readonly usuarioRolRepository: Repository<SistemaUsuarioRol>,
  ) {}

  // HU-2.01 — Crear rol
  async create(dto: CreateRolDto): Promise<SistemaRol> {
    const existe = await this.rolRepository.findOne({
      where: { nombre: dto.nombre },
    });
    if (existe) {
      throw new ConflictException(`El rol "${dto.nombre}" ya existe`);
    }
    const rol = this.rolRepository.create(dto);
    return this.rolRepository.save(rol);
  }

  // HU-2.02 — Listar todos los roles
  // `sistema`: el código depende de ese rol (no se puede renombrar ni eliminar)
  async findAll(): Promise<(SistemaRol & { sistema: boolean })[]> {
    const roles = await this.rolRepository.find({
      order: { nombre: 'ASC' },
    });
    return roles.map((r) => ({ ...r, sistema: esRolDelSistema(r.nombre) }));
  }

  // HU-2.01 — Obtener un rol por ID
  async findOne(id: number): Promise<SistemaRol> {
    const rol = await this.rolRepository.findOne({ where: { id } });
    if (!rol) {
      throw new NotFoundException(`Rol con id ${id} no encontrado`);
    }
    return rol;
  }

  // HU-2.01 — Actualizar rol: solo la descripción. El nombre no se puede cambiar
  // porque el código reconoce los roles por su nombre.
  async update(id: number, dto: UpdateRolDto): Promise<SistemaRol> {
    const rol = await this.findOne(id);
    if (dto.nombre !== undefined && dto.nombre.trim() !== rol.nombre) {
      throw new BadRequestException(
        `El nombre del rol "${rol.nombre}" no se puede cambiar: el sistema lo usa para dar los permisos. Solo se puede editar la descripción.`,
      );
    }
    if (dto.descripcion !== undefined) {
      const descripcion = dto.descripcion.trim();
      rol.descripcion = (descripcion === '' ? null : descripcion) as string;
    }
    return this.rolRepository.save(rol);
  }

  // HU-2.01 — Eliminar rol (soft delete via activo)
  async remove(id: number): Promise<{ message: string }> {
    const rol = await this.findOne(id);
    if (esRolDelSistema(rol.nombre)) {
      throw new BadRequestException(
        `El rol "${rol.nombre}" es del sistema y no se puede eliminar: el sistema lo usa para dar los permisos.`,
      );
    }
    rol.activo = false;
    await this.rolRepository.save(rol);
    return { message: `Rol "${rol.nombre}" desactivado correctamente` };
  }

  // HU-2.03 — Asignar rol a usuario
  async asignarRol(dto: AsignarRolDto): Promise<SistemaUsuarioRol> {
  const rol = await this.findOne(dto.id_rol);
  // BUG-F14.1: un rol desactivado no se puede asignar
  if (!rol.activo) {
    throw new BadRequestException(`El rol "${rol.nombre}" está desactivado y no se puede asignar.`);
  }

  const existente = await this.usuarioRolRepository.findOne({
    where: { cod_usu: dto.cod_usu, id_rol: dto.id_rol },
  });

  if (existente) {
    throw new ConflictException(
      `El usuario ${dto.cod_usu} ya tiene asignado el rol ${dto.id_rol}`,
    );
  }

  const nuevo = this.usuarioRolRepository.create(dto);
  return this.usuarioRolRepository.save(nuevo);
}

async quitarRol(cod_usu: string, id_rol: number): Promise<{ message: string }> {
  const usuarioRol = await this.usuarioRolRepository.findOne({
    where: { cod_usu, id_rol },
  });

  if (!usuarioRol) {
    throw new NotFoundException(
      `El usuario ${cod_usu} no tiene asignado el rol ${id_rol}`,
    );
  }

  await this.usuarioRolRepository.remove(usuarioRol);
  return { message: `Rol ${id_rol} removido del usuario ${cod_usu}` };
}

async getRolesDeUsuario(cod_usu: string): Promise<SistemaUsuarioRol[]> {
  return this.usuarioRolRepository.find({
    where: { cod_usu },
    relations: ['rol'],
  });
}
}