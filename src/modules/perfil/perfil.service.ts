import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { CambiarContrasenaDto } from './dto/cambiar-contrasena.dto';

const MAX_FALLOS = 5;
const BLOQUEO_MS = 5 * 60 * 1000;

/** "Mi perfil": los datos del usuario que inició sesión y el cambio de su contraseña. */
@Injectable()
export class PerfilService {
  // Contraseña actual equivocada: 5 intentos y 5 minutos de espera (igual que el login)
  private readonly fallos = new Map<
    string,
    { fallos: number; hasta: number }
  >();

  constructor(
    private readonly dataSource: DataSource,
    private readonly auditoria: AuditoriaService,
  ) {}

  async obtener(cod_usu: string) {
    const filas: Record<string, unknown>[] = await this.dataSource.query(
      `
      SELECT
        u.COD_USU as codUsu, u.NOM_USU as nombre, u.AP_USU as apellido, u.ALIAS as alias,
        u.email as email, u.TEL_USU as telefono, u.CEL_USU as celular,
        u.COD_CAR as codCargo, c.DESC_CAR as cargo,
        u.COD_SUC as codSuc, LTRIM(RTRIM(s.NOM_SUC)) as sucursal
      FROM USUARIO u
      LEFT JOIN CARGO c ON c.COD_CAR = u.COD_CAR
      LEFT JOIN SUCURSAL s ON s.COD_SUC = u.COD_SUC
      WHERE u.COD_USU = @0
    `,
      [cod_usu],
    );
    if (!filas.length) throw new NotFoundException('Usuario no encontrado');

    const roles: { nombre: string }[] = await this.dataSource.query(
      `
      SELECT r.nombre as nombre
      FROM SISTEMA_USUARIO_ROL ur
      INNER JOIN SISTEMA_ROLES r ON r.id = ur.id_rol
      WHERE ur.cod_usu = @0 AND r.activo = 1
      ORDER BY r.nombre
    `,
      [cod_usu],
    );

    let almacenes: { codSuc: string; nombre: string }[] = [];
    try {
      almacenes = await this.dataSource.query(
        `SELECT ua.cod_suc as codSuc, LTRIM(RTRIM(s.NOM_SUC)) as nombre
         FROM SISTEMA_USUARIO_ALMACEN ua
         INNER JOIN SUCURSAL s ON s.COD_SUC = ua.cod_suc
         WHERE ua.cod_usu = @0 AND ua.activo = 1
         ORDER BY ua.cod_suc`,
        [cod_usu],
      );
    } catch {
      almacenes = [];
    }

    const limpiar = (v: unknown) => {
      const t =
        typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
      return t && t !== '0' && t.toUpperCase() !== 'NINGUNO' ? t : null;
    };
    const u = filas[0];
    return {
      codUsu: cod_usu,
      nombre: limpiar(u.nombre),
      apellido: limpiar(u.apellido),
      alias: limpiar(u.alias),
      email: limpiar(u.email),
      telefono: limpiar(u.telefono),
      celular: limpiar(u.celular),
      cargo: limpiar(u.cargo),
      sucursal: limpiar(u.sucursal),
      codSuc: limpiar(u.codSuc),
      roles: roles.map((r) => r.nombre),
      almacenesACargo: almacenes.map((a) => ({
        codSuc: String(a.codSuc).trim(),
        nombre: a.nombre,
      })),
    };
  }

  async cambiarContrasena(cod_usu: string, dto: CambiarContrasenaDto) {
    this.verificarBloqueo(cod_usu);
    const filas: { clave: string | null }[] = await this.dataSource.query(
      `SELECT [CONTRASEÑA] as clave FROM USUARIO WHERE COD_USU = @0 AND baja = '0'`,
      [cod_usu],
    );
    if (!filas.length) throw new NotFoundException('Usuario no encontrado');
    // Contraseña en texto plano (sistema anterior), igual que el login
    if ((filas[0].clave ?? '') !== dto.actual) {
      this.registrarFallo(cod_usu);
      // 400 y no 401: un 401 cierra la sesión en el frontend
      throw new BadRequestException('La contraseña actual no es correcta');
    }
    this.fallos.delete(cod_usu);
    if (dto.nueva === dto.actual) {
      throw new BadRequestException(
        'La contraseña nueva debe ser distinta de la actual',
      );
    }

    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await qr.query(
        `UPDATE USUARIO SET [CONTRASEÑA] = @0 WHERE COD_USU = @1`,
        [dto.nueva, cod_usu],
      );
      // Nunca se guarda la contraseña en la auditoría
      await this.auditoria.registrar(
        {
          cod_usu,
          modulo: 'USUARIO',
          accion: 'CAMBIAR_CLAVE',
          documento: cod_usu,
          descripcion: 'Cambió su propia contraseña desde Mi perfil',
        },
        qr,
      );
      await qr.commitTransaction();
    } catch (e) {
      await qr.rollbackTransaction();
      throw e;
    } finally {
      await qr.release();
    }
    return { message: 'Contraseña actualizada' };
  }

  private verificarBloqueo(cod_usu: string) {
    const r = this.fallos.get(cod_usu);
    if (!r || r.hasta <= Date.now()) {
      if (r && r.hasta > 0) this.fallos.delete(cod_usu);
      return;
    }
    const min = Math.ceil((r.hasta - Date.now()) / 60000);
    throw new HttpException(
      `Demasiados intentos fallidos. Intente nuevamente en ${min} min.`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private registrarFallo(cod_usu: string) {
    const r = this.fallos.get(cod_usu) ?? { fallos: 0, hasta: 0 };
    r.fallos += 1;
    if (r.fallos >= MAX_FALLOS) {
      r.hasta = Date.now() + BLOQUEO_MS;
      r.fallos = 0;
    }
    this.fallos.set(cod_usu, r);
  }
}
